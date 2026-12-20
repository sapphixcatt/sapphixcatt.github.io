/*
 * screen.js: the bare-screen shell around the wasmdroid page.
 *
 * There is no toolbar or other page chrome. The phone fills the window at its
 * largest aspect-correct size and stays centred.
 *
 *  - Rotation: once Android runs, the guest is allowed to rotate its display
 *    for landscape apps. Its scanout stays the portrait framebuffer with the
 *    landscape picture drawn sideways in it, so this script turns the canvas
 *    upright, switches the frame to the landscape shape, and maps pointer
 *    coordinates back into the scanout. When the app returns to portrait the
 *    frame switches back.
 *  - Input: a transparent touch layer forwards pointerdown / pointermove /
 *    pointerup (and Chromium pointerrawupdate, with coalesced samples) straight
 *    to Android's touchscreen. It bypasses the page's tap-latency probe, which
 *    otherwise does a full-canvas getImageData readback on every press. Wheel
 *    steps, right-click Back, keyboard typing and drag-and-drop still work.
 *  - The page's own error card is mirrored into a visible alert.
 *
 * Boot, restore, APK installs and the save format remain the official wasmdroid
 * implementation; this shell only invokes its built-in browser save on an idle
 * schedule, and changes no emulator code.
 */
(() => {
	"use strict";

	const BTN_LEFT = 272;
	const KEY_BACK = 158;

	// Wheel scrolling values, matching Android's touchscreen scrolling in the page.
	const WHEEL_PIXELS = 100;
	const WHEEL_SWIPE = 0.1;
	const SWIPE_MARGIN = 0.12;
	const SWIPE_MOVES = 4;
	const SWIPE_MOVE_MS = 16;
	const SWIPE_HOLD_MS = 80;
	const SWIPE_MIN_STEPS = 0.25;
	const SWIPE_MAX_STEPS = 3;

	const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

	let left = null;
	let canvas = null;
	let overlay = null;
	let alert = null;
	let drop = null;
	let dismissedError = "";
	let checking = false;

	// ---- rotation ------------------------------------------------------------
	/** Android display rotation (SurfaceFlinger's mRotation): 0, 1, 2 or 3. */
	let rotation = 0;
	let boundVm = null;
	let rotationUnlocked = false;
	let unlockBusy = false;
	let unlockAt = 0;
	let queryBusy = false;
	let queriedOnce = false;
	let lastSeq = -1;
	let lastQueryAt = 0;
	let lastFrameAt = 0;
	let wasActive = false;
	let idleAt = 0;
	let idlePending = false;
	let burstUntil = 0;
	let touchRect = null;

	// The page's built-in "Save my phone" action writes a resumable save to
	// this browser's OPFS without ending Android. Use that same action for
	// periodic autosaves rather than inventing a second snapshot format.
	const AUTO_SAVE_EVERY_MS = 5 * 60 * 1000;
	const AUTO_SAVE_IDLE_MS = 8 * 1000;
	const AUTO_SAVE_EVENT_IDLE_MS = 5 * 1000;
	const AUTO_SAVE_MIN_GAP_MS = 30 * 1000;
	const AUTO_SAVE_RETRY_MS = 15 * 1000;
	const DISK_WRITE_SETTLE_MS = 5 * 1000;
	let autoSaveDueAt = 0;
	let autoSaveNotBefore = 0;
	let autoSavePendingReason = "";
	let lastApkState = "";
	let lastDiskWriteCount = null;
	let diskWriteQuietDueAt = 0;
	let lastFocusedPackage = null;
	let autoSaveLastActivity = performance.now();
	let autoSaveAttemptAt = 0;
	let autoSaveBusy = false;
	let autoSaveReplaceClicked = false;
	let autoSaveEntry = null;
	let autoSaveNotice = null;
	let autoSaveLastNotice = "";
	let autoSaveEnabled = true;

	/** Ask for the rotation more often for a short while (after a tap, a launch...). */
	function burstRotation(ms = 2500) {
		const now = performance.now();
		const until = now + ms;
		if (until > burstUntil) burstUntil = until;
		markActivity();
	}

	function showAutoSaveNotice(message, failed = false) {
		if (!autoSaveNotice) return;
		autoSaveNotice.textContent = message;
		autoSaveNotice.classList.toggle("aw-failed", failed);
		autoSaveNotice.classList.add("aw-on");
		clearTimeout(autoSaveNotice.timer);
		autoSaveNotice.timer = setTimeout(() => autoSaveNotice?.classList.remove("aw-on"), failed ? 12_000 : 4_000);
	}

	function finishAutoSave(now, success, message) {
		autoSaveBusy = false;
		autoSaveReplaceClicked = false;
		autoSaveEntry = null;
		autoSaveNotBefore = now + (success ? AUTO_SAVE_MIN_GAP_MS : AUTO_SAVE_RETRY_MS);
		if (!success) autoSavePendingReason ||= "retry after the previous autosave failed";
		autoSaveDueAt = autoSavePendingReason
			? Math.max(now + AUTO_SAVE_EVENT_IDLE_MS, autoSaveNotBefore)
			: now + (success ? AUTO_SAVE_EVERY_MS : AUTO_SAVE_RETRY_MS);
		if (!success) {
			showAutoSaveNotice(message, true);
			autoSaveLastNotice = message;
		}
	}

	function markActivity() {
		autoSaveLastActivity = performance.now();
	}

	function requestAutoSave(reason, now = performance.now()) {
		autoSavePendingReason = reason;
		if (!autoSaveBusy) autoSaveDueAt = Math.max(now + AUTO_SAVE_EVENT_IDLE_MS, autoSaveNotBefore);
	}

	function observeGuestChanges(now) {
		const state = globalThis.android?.state;
		const apk = typeof state?.apk === "string" ? state.apk : "";
		if (apk && apk !== lastApkState) {
			lastApkState = apk;
			if (/\b(installed|opened)\b/i.test(apk)) requestAutoSave("App installed or launched", now);
		}

		const disk = typeof state?.disk === "string" ? state.disk : "";
		const writes = /\b([0-9]+) writes\b/.exec(disk);
		if (writes) {
			const count = Number(writes[1]);
			if (lastDiskWriteCount === null) lastDiskWriteCount = count;
			else if (count > lastDiskWriteCount) {
				lastDiskWriteCount = count;
				diskWriteQuietDueAt = now + DISK_WRITE_SETTLE_MS;
			} else if (count < lastDiskWriteCount) {
				lastDiskWriteCount = count;
				diskWriteQuietDueAt = 0;
			}
		}
		if (diskWriteQuietDueAt && now >= diskWriteQuietDueAt) {
			diskWriteQuietDueAt = 0;
			requestAutoSave("Android settings or app data changed", now);
		}
	}

	function autoSaveTick(now) {
		if (!autoSaveEnabled || !boundVm || document.visibilityState === "prerender") return;
		const button = document.getElementById("row-save");
		if (autoSaveBusy) {
			// Replacing this browser's previous autosave is expected. The app
			// asks for confirmation on every replacement, so confirm only that
			// exact dialog while an autosave is already in progress.
			const replaceDialog = document.getElementById("replace-ask");
			if (!autoSaveReplaceClicked && replaceDialog && /Replace your saved phone\?/.test(replaceDialog.textContent || "")) {
				const replace = [...replaceDialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Replace");
				if (replace && !replace.disabled) {
					autoSaveReplaceClicked = true;
					replace.click();
				}
			}

			const outcome = autoSaveEntry?.outcome;
			if (outcome && outcome !== "saving") {
				if (outcome === "saved" || outcome === "copied") {
					finishAutoSave(now, true, "");
				} else {
					const reason = autoSaveEntry.error || outcome;
					finishAutoSave(now, false, `Autosave failed: ${String(reason).slice(0, 180)}`);
				}
			} else if (!autoSaveEntry && now - autoSaveAttemptAt > 5_000) {
				finishAutoSave(now, false, "Autosave did not start: the Save my phone control is unavailable");
			}
			return;
		}
		if (now < autoSaveDueAt || fingerDown || wheelFinger) return;
		if (!button) {
			finishAutoSave(now, false, "Autosave unavailable: wasmdroid has no Save my phone control in this session");
			return;
		}
		if (button.disabled) {
			finishAutoSave(now, false, "Autosave is blocked because wasmdroid has disabled Save my phone");
			return;
		}
		if (button.getAttribute("aria-busy") === "true") {
			autoSaveNotBefore = now + AUTO_SAVE_RETRY_MS;
			autoSaveDueAt = autoSaveNotBefore;
			return;
		}

		const seq = boundVm.gl?.gpu?.scanout?.seq ?? -1;
		if (seq !== lastSeq || now - lastFrameAt < 2_500) {
			const message = "Autosave waiting for Android's screen to become idle";
			if (message !== autoSaveLastNotice) {
				showAutoSaveNotice(message);
				autoSaveLastNotice = message;
			}
			return;
		}
		if (now - autoSaveLastActivity < AUTO_SAVE_IDLE_MS) return;

		autoSaveAttemptAt = now;
		autoSaveBusy = true;
		autoSaveReplaceClicked = false;
		autoSavePendingReason = "";
		const savesBefore = globalThis.android?.facts?.phoneSaves?.length ?? 0;
		button.click();
		autoSaveEntry = globalThis.android?.facts?.phoneSaves?.length > savesBefore
			? globalThis.android.facts.phoneSaves.at(-1)
			: null;
		autoSaveNotBefore = now + AUTO_SAVE_MIN_GAP_MS;
		autoSaveDueAt = now + AUTO_SAVE_RETRY_MS;
	}

	function queryRotation(vm, now) {
		queryBusy = true;
		queriedOnce = true;
		lastQueryAt = now;
		runGuest(vm, "dumpsys window displays 2>/dev/null | grep -E 'mRotation=[0-9]|mCurrentFocus=Window'")
			.then((r) => {
				if (boundVm !== vm) return;
				const output = r?.stdout || "";
				const m = /mRotation=([0-9])/.exec(output);
				if (m) applyRotation(Number(m[1]));
				const focus = /mCurrentFocus=Window\{[^}]*\s([^/\s]+)\//.exec(output);
				if (focus) {
					const pkg = focus[1];
					if (lastFocusedPackage !== null && pkg !== lastFocusedPackage) {
						requestAutoSave("Foreground app changed");
					}
					lastFocusedPackage = pkg;
				}
			})
			.catch(() => {})
			.finally(() => {
				queryBusy = false;
			});
	}

	/** Map a point in the upright, visible frame (0..1) into the raw portrait scanout (0..1). */
	function displayToRaw(x, y) {
		switch (rotation) {
			case 1:
				return [1 - y, x];
			case 2:
				return [1 - x, 1 - y];
			case 3:
				return [y, 1 - x];
			default:
				return [x, y];
		}
	}

	function applyRotation(value) {
		if (!left) return;
		const r = value >= 0 && value <= 3 ? value | 0 : 0;
		const previous = rotation;
		rotation = r;
		if (previous !== r && boundVm && queriedOnce) requestAutoSave("Android display orientation changed");
		let w = canvas?.width || 0;
		let h = canvas?.height || 0;
		if (!w || !h) {
			const cs = getComputedStyle(left);
			w = parseFloat(cs.getPropertyValue("--pw")) || 1080;
			h = parseFloat(cs.getPropertyValue("--ph")) || 1920;
		}
		const sideways = r === 1 || r === 3;
		left.dataset.awRot = String(r);
		left.style.setProperty("--aw-aspect-w", String(sideways ? h : w));
		left.style.setProperty("--aw-aspect-h", String(sideways ? w : h));
		touchRect = null;
	}

	function runGuest(vm, script) {
		return vm.exec("sh", ["-c", script]);
	}

	/**
	 * Watch the running machine. Until the guest accepts `wm`, retry the
	 * rotation unlock sparingly. After that the display rotation is read with
	 * one short shell command:
	 *  - straight after boot, apps launching (frames starting) or a tap, a
	 *    short burst of reads catches a rotation change quickly;
	 *  - while an app animates continuously, a slow read (every 4 s) is kept
	 *    as a safety net so games do not pay for shell commands;
	 *  - while the phone is still, nothing is run in the guest at all.
	 * That keeps the guest's CPUs for Android while still turning the frame
	 * within a few hundred milliseconds of a landscape app opening.
	 */
	function monitor() {
		const vm = globalThis.vm;
		if (vm && vm !== boundVm) {
			boundVm = vm;
			autoSaveNotBefore = performance.now() + 15_000;
			autoSaveDueAt = autoSaveNotBefore;
			autoSaveLastActivity = performance.now();
			autoSavePendingReason = "";
			lastApkState = globalThis.android?.state?.apk ?? "";
			lastDiskWriteCount = null;
			diskWriteQuietDueAt = 0;
			lastFocusedPackage = null;
			autoSaveBusy = false;
			autoSaveReplaceClicked = false;
			autoSaveEntry = null;
			resetInput();
			applyRotation(0);
			rotationUnlocked = false;
			unlockBusy = false;
			unlockAt = 0;
			queryBusy = false;
			queriedOnce = false;
			lastSeq = -1;
			lastQueryAt = 0;
			lastFrameAt = 0;
			wasActive = false;
			idleAt = 0;
			idlePending = false;
			burstUntil = 0;
		}
		if (!boundVm) return;
		const now = performance.now();
		observeGuestChanges(now);
		autoSaveTick(now);
		if (!rotationUnlocked) {
			if (unlockBusy || now - unlockAt < 800) return;
			unlockAt = now;
			unlockBusy = true;
			runGuest(boundVm, "wm fixed-to-user-rotation disabled 2>&1")
				.then((r) => {
					if (boundVm !== vm) return;
					if (r && r.exitCode === 0) {
						rotationUnlocked = true;
						lastSeq = -1;
						queriedOnce = false;
						burstUntil = performance.now() + 1800;
					}
				})
				.catch(() => {})
				.finally(() => {
					unlockBusy = false;
				});
			return;
		}
		if (queryBusy) return;
		let seq = -1;
		try {
			seq = boundVm.gl?.gpu?.scanout?.seq ?? -1;
		} catch {}
		if (seq !== lastSeq) {
			lastSeq = seq;
			lastFrameAt = now;
		}
		const activeNow = now - lastFrameAt < 1200 && lastFrameAt > 0;
		if (activeNow && !wasActive) {
			burstRotation(1800);
			idlePending = false;
		} else if (!activeNow && wasActive) {
			idleAt = now;
			idlePending = true;
		}
		wasActive = activeNow;

		if (!queriedOnce) {
			idlePending = false;
			queryRotation(boundVm, now);
			return;
		}
		if (now < burstUntil) {
			if (now - lastQueryAt >= 330) queryRotation(boundVm, now);
			return;
		}
		if (activeNow) {
			if (now - lastQueryAt >= 4000) queryRotation(boundVm, now);
			return;
		}
		if (idlePending && now - idleAt >= 500 && now - lastQueryAt >= 500) {
			idlePending = false;
			queryRotation(boundVm, now);
		}
	}

	// ---- touch / pointer input ------------------------------------------------
	let active = null;
	let fingerDown = false;
	let wheelPending = 0;
	let wheelAt = [0.5, 0.5];
	let wheelGen = 0;
	let wheelTimers = [];
	let wheelFinger = false;

	function evdev(vm = boundVm) {
		return vm?.evdev;
	}

	function sendPoint(raw) {
		const ev = evdev();
		if (ev) ev.moveTo(raw[0], raw[1]);
	}

	function sendFinger(down) {
		const ev = evdev();
		if (ev) ev.tabletButton(BTN_LEFT, down);
	}

	function tapKey(code) {
		const ev = evdev();
		if (!ev) return;
		ev.key(code, true);
		setTimeout(() => evdev()?.key(code, false), 60);
	}

	function clearWheelTimers() {
		for (const t of wheelTimers) clearTimeout(t);
		wheelTimers = [];
	}

	/** Stop a running wheel swipe, lifting its finger if it had one down. */
	function cancelWheel(clearPending = true) {
		wheelGen++;
		clearWheelTimers();
		if (clearPending) wheelPending = 0;
		if (wheelFinger) {
			wheelFinger = false;
			sendFinger(false);
		}
	}

	function nextWheel() {
		if (wheelTimers.length || fingerDown || Math.abs(wheelPending) < SWIPE_MIN_STEPS) return;
		const steps = Math.max(-SWIPE_MAX_STEPS, Math.min(SWIPE_MAX_STEPS, wheelPending));
		wheelPending = 0;
		const d = steps * WHEEL_SWIPE;
		const lo = SWIPE_MARGIN;
		const hi = 1 - SWIPE_MARGIN;
		const x0 = Math.min(hi, Math.max(lo, wheelAt[0]));
		const y0 = Math.min(hi - Math.max(0, d), Math.max(lo - Math.min(0, d), wheelAt[1]));
		const gen = ++wheelGen;
		const at = (x, y) => sendPoint(displayToRaw(x, y));

		at(x0, y0);
		sendFinger(true);
		wheelFinger = true;
		for (let i = 1; i <= SWIPE_MOVES; i++) {
			const t = setTimeout(() => {
				if (gen !== wheelGen) return;
				at(x0, y0 + (d * i) / SWIPE_MOVES);
			}, i * SWIPE_MOVE_MS);
			wheelTimers.push(t);
		}
		const end = setTimeout(() => {
			if (gen !== wheelGen) return;
			wheelFinger = false;
			sendFinger(false);
			wheelTimers = [];
			nextWheel();
		}, SWIPE_MOVES * SWIPE_MOVE_MS + SWIPE_HOLD_MS);
		wheelTimers.push(end);
	}

	/**
	 * Cache the overlay's box for the duration of a gesture so a drag with
	 * many coalesced pointer samples never reads layout per sample.
	 */
	function updateTouchRect() {
		touchRect = overlay ? overlay.getBoundingClientRect() : null;
		return touchRect;
	}

	/** A pointer's position in the visible frame, 0..1 from its left/top edges. */
	function framePoint(e, r = touchRect || updateTouchRect()) {
		if (!r) return [0.5, 0.5];
		return [clamp01((e.clientX - r.left) / Math.max(1, r.width)), clamp01((e.clientY - r.top) / Math.max(1, r.height))];
	}

	function rawFromEvent(e) {
		const p = framePoint(e);
		return displayToRaw(p[0], p[1]);
	}

	function resetInput() {
		active = null;
		fingerDown = false;
		clearWheelTimers();
		wheelFinger = false;
		wheelPending = 0;
		wheelGen++;
	}

	function releaseFinger() {
		active = null;
		wheelPending = 0;
		if (fingerDown) {
			fingerDown = false;
			sendFinger(false);
		}
	}

	function onPointerDown(e) {
		if (e.pointerType === "mouse" && e.button === 2) {
			e.preventDefault();
			burstRotation();
			tapKey(KEY_BACK);
			return;
		}
		if (e.button !== 0 || active !== null) return;
		e.preventDefault();
		burstRotation();
		if (document.activeElement !== canvas) {
			try {
				canvas?.focus({ preventScroll: true });
			} catch {}
		}
		updateTouchRect();
		active = e.pointerId;
		try {
			overlay.setPointerCapture(e.pointerId);
		} catch {}
		cancelWheel(true);
		sendPoint(rawFromEvent(e));
		fingerDown = true;
		sendFinger(true);
	}

	function onPointerMove(e) {
		if (e.pointerId !== active) return;
		let samples = null;
		try {
			if (typeof e.getCoalescedEvents === "function") samples = e.getCoalescedEvents();
		} catch {}
		if (samples && samples.length) {
			for (const s of samples) sendPoint(rawFromEvent(s));
		} else {
			sendPoint(rawFromEvent(e));
		}
	}

	function onPointerUp(e) {
		if (e.pointerId !== active) return;
		releaseFinger();
		burstRotation();
	}

	function onPointerCancel(e) {
		if (e && e.pointerId !== undefined && e.pointerId !== active) return;
		releaseFinger();
	}

	function onWheel(e) {
		if (e.ctrlKey) return;
		e.preventDefault();
		const r = touchRect || updateTouchRect();
		const h = r?.height || 1;
		const px = e.deltaMode === 1 ? (e.deltaY * WHEEL_PIXELS) / 3 : e.deltaMode === 2 ? e.deltaY * h : e.deltaY;
		const steps = -px / WHEEL_PIXELS;
		if (!steps) return;
		markActivity();
		wheelAt = framePoint(e);
		wheelPending = Math.max(-SWIPE_MAX_STEPS, Math.min(SWIPE_MAX_STEPS, wheelPending + steps));
		nextWheel();
	}

	function buildTouch(screen) {
		overlay = document.createElement("div");
		overlay.className = "aw-touch";
		overlay.setAttribute("aria-hidden", "true");
		overlay.addEventListener("contextmenu", (e) => e.preventDefault());
		overlay.addEventListener("pointerdown", onPointerDown);
		// Chromium exposes pointerrawupdate (uncollapsed, as soon as the pointer
		// moves); other browsers use pointermove with getCoalescedEvents().
		overlay.addEventListener("onpointerrawupdate" in window ? "pointerrawupdate" : "pointermove", onPointerMove);
		overlay.addEventListener("pointerup", onPointerUp);
		overlay.addEventListener("pointercancel", onPointerCancel);
		overlay.addEventListener("lostpointercapture", onPointerCancel);
		overlay.addEventListener("wheel", onWheel, { passive: false });
		overlay.addEventListener("selectstart", (e) => e.preventDefault());
		document.addEventListener("keydown", (e) => {
			if (document.activeElement === canvas) markActivity();
		}, true);
		const release = () => {
			resetInput();
			// Let Android lift whatever the overlay's finger was holding.
			evdev()?.releaseAll?.();
		};
		window.addEventListener("blur", release);
		window.addEventListener("resize", () => {
			touchRect = null;
		});
		window.addEventListener("orientationchange", () => {
			touchRect = null;
		});
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "hidden") {
				release();
				// Use the last idle opportunity before a browser suspends this tab.
				// Do not force a save if one just completed: the normal interval
				// still prevents expensive repeated snapshots on tab switching.
				const now = performance.now();
				autoSaveLastActivity = now - AUTO_SAVE_IDLE_MS;
				autoSaveDueAt = Math.max(now, autoSaveNotBefore);
				autoSaveTick(now);
			}
		});
		screen.append(overlay);
	}

	// ---- overlays and diagnostics --------------------------------------------
	function buildOverlays() {
		if (!autoSaveNotice) {
			autoSaveNotice = document.createElement("div");
			autoSaveNotice.className = "aw-save-status";
			autoSaveNotice.setAttribute("role", "status");
			autoSaveNotice.setAttribute("aria-live", "polite");
			left.append(autoSaveNotice);
		}
		if (!drop) {
			drop = document.createElement("div");
			drop.className = "aw-drop";
			drop.setAttribute("aria-hidden", "true");
			const text = document.createElement("span");
			text.textContent = "Drop an APK to install (.apk, .apks, .xapk, .apkm)";
			drop.append(text);
			left.append(drop);
		}
		if (!alert) {
			alert = document.createElement("div");
			alert.className = "aw-alert";
			alert.setAttribute("role", "alert");
			const body = document.createElement("div");
			body.className = "aw-alert-body";
			const close = document.createElement("button");
			close.type = "button";
			close.setAttribute("aria-label", "Dismiss");
			close.textContent = "×";
			close.addEventListener("click", () => {
				dismissedError = alert.dataset.text || "";
				alert.classList.remove("aw-on");
			});
			alert.append(body, close);
			left.append(alert);
		}
	}

	function watchErrors() {
		if (!alert) return;
		const err = document.getElementById("android-error");
		const fresh = document.getElementById("fresh");
		let title = "";
		let msg = "";
		if (err) {
			title = document.getElementById("android-error-title")?.textContent?.trim() || "";
			msg = document.getElementById("android-error-msg")?.textContent?.trim() || err.textContent?.trim() || "";
		}
		if (!msg && fresh && !fresh.hidden) msg = fresh.textContent?.trim() || "";
		const text = `${title}\n${msg}`.trim();
		const body = alert.querySelector(".aw-alert-body");
		if (!text) {
			alert.classList.remove("aw-on");
			return;
		}
		if (text === dismissedError) return;
		if (alert.dataset.text === text && alert.classList.contains("aw-on")) return;
		alert.dataset.text = text;
		body.replaceChildren();
		if (title) {
			const strong = document.createElement("strong");
			strong.textContent = title;
			body.append(strong);
		}
		if (msg) {
			const p = document.createElement("span");
			p.textContent = msg;
			body.append(p);
		}
		alert.classList.add("aw-on");
	}

	function watchBody() {
		if (checking) return;
		checking = true;
		requestAnimationFrame(() => {
			checking = false;
			watchErrors();
		});
	}

	function watchDrop() {
		let dragDepth = 0;
		const hasFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
		window.addEventListener("dragenter", (e) => {
			if (!hasFiles(e)) return;
			dragDepth++;
			drop?.classList.add("aw-on");
		});
		window.addEventListener("dragleave", (e) => {
			if (!hasFiles(e)) return;
			dragDepth = Math.max(0, dragDepth - 1);
			if (dragDepth === 0) drop?.classList.remove("aw-on");
		});
		window.addEventListener("drop", () => {
			dragDepth = 0;
			drop?.classList.remove("aw-on");
			watchBody();
		}, { passive: true });
	}

	function setup() {
		left = document.getElementById("left");
		if (!left) return false;
		canvas = document.getElementById("fb");
		const screen = left.querySelector(".android-screen");
		if (!canvas || !screen) return false;

		// An opaque, low-latency 2D context for the page's scanout painter.
		// Creating it here (before Start) makes the page's later
		// getContext("2d") reuse it.
		try {
			canvas.getContext("2d", { alpha: false, desynchronized: true });
		} catch {}

		buildOverlays();
		buildTouch(screen);
		watchDrop();
		applyRotation(0);
		watchErrors();

		const mo = new MutationObserver(watchBody);
		mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden", "disabled"] });

		setInterval(monitor, 250);
		return true;
	}

	function boot() {
		if (setup()) return;
		const mo = new MutationObserver(() => {
			if (setup()) mo.disconnect();
		});
		mo.observe(document.documentElement, { childList: true, subtree: true });
		setTimeout(() => mo.disconnect(), 30000);
	}

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
	else boot();
})();
