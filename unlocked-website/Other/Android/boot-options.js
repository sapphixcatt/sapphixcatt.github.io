/*
 * boot-options.js: runs before the wasmdroid page module, so the page's own
 * settings (resolution and CPU count) can be chosen without its hidden
 * settings panel.
 *
 *   ?res=1440 | 1080     choose the phone's screen size (saved for later visits)
 *   ?cpus=8 | 4          choose the phone's CPU count (saved for later visits)
 *
 * With no stored choice the phone defaults to the sharpest screen (1440p) and
 * the most CPUs this computer can use (8 when it has at least 8 hardware
 * threads, else 4 — the page itself lowers an unsupported count).
 * The two parameters are removed from the address bar after being saved.
 */
(() => {
	"use strict";
	const RES_KEY = "wasmdroid.res";
	const CPU_KEY = "kw.android-cpus";
	let params;
	try {
		params = new URLSearchParams(location.search);
	} catch {
		return;
	}
	const has = (k) => params.has(k);
	let changed = false;
	try {
		const res = params.get("res");
		if (res === "1440" || res === "1080") {
			localStorage.setItem(RES_KEY, res);
			changed = true;
		} else if (localStorage.getItem(RES_KEY) !== "1440" && localStorage.getItem(RES_KEY) !== "1080") {
			localStorage.setItem(RES_KEY, "1440");
		}
	} catch {}
	try {
		const cpus = params.get("cpus");
		if (cpus === "8" || cpus === "4") {
			localStorage.setItem(CPU_KEY, cpus);
			changed = true;
		} else if (localStorage.getItem(CPU_KEY) === null) {
			const cores = Number(navigator.hardwareConcurrency) || 0;
			if (cores >= 8) localStorage.setItem(CPU_KEY, "8");
		}
	} catch {}
	// Low-latency 2D canvas: ask the browser for an opaque, desynchronised
	// context before the page creates its own without those hints. The page
	// only ever draws the full opaque scanout into it, so nothing changes
	// visually; on Chromium the canvas skips a compositing copy per frame.
	try {
		const proto = HTMLCanvasElement.prototype;
		const original = proto.getContext;
		if (typeof original === "function") {
			proto.getContext = function (type, attrs) {
				if (this.id === "fb" && type === "2d") {
					return original.call(this, type, Object.assign({}, attrs, { alpha: false, desynchronized: true }));
				}
				return original.apply(this, arguments);
			};
		}
	} catch {}

	if (changed) {
		try {
			params.delete("res");
			params.delete("cpus");
			const qs = params.toString();
			history.replaceState(history.state, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
		} catch {}
	}
})();
