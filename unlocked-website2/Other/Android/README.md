# wasmdroid — screen-only web Android emulator

Android 17 (LineageOS 24) running in a browser tab on a real Linux kernel compiled to
WebAssembly, using [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) (built on
[unkernel](https://github.com/pi0/unkernel)). This project keeps **only the Android
screen**: no landing copy, side panel, toolbar, bottom bar or footer. The phone
display is centred in the window and scales to the largest size that fits while
keeping its exact shape, so it never stretches or crops.

* Two screen profiles: **1440 × 2560 (1440p)** and **1080 × 1920 (1080p)**.
* Landscape apps are turned upright and fill the window as a landscape screen; the
  frame switches shape and touch coordinates are mapped back to the scanout.
* Touch input is forwarded straight to Android through a transparent overlay with no
  tap-probe readback delay.
* APK installs still work (`apk`, `apks`, `xapk`, `apkm`).

## Run it

Requires **Node.js 22 or later** and a desktop browser with **WebGL2 + JSPI**
(Chrome, Edge, Firefox or Opera; Brave needs Shields off for the page).
The phone runs locally on your CPU — it needs several GB of RAM. From the saved
snapshot it is usually ready in about 5–15 seconds after pressing **Start**.

From the project folder run `npm start`, or run `node server.mjs` from inside
`android-web/`. To download the data files if needed, use `npm run download` from the
project folder or `npm run download` inside `android-web/`.

```sh
npm start
```

Then open **http://127.0.0.1:8497** (only `127.0.0.1` / `localhost` works, because the
browser needs a secure context; the page also has COOP/COEP headers for
`SharedArrayBuffer`). Press **Start** on the phone, wait for the LineageOS home screen.

* The first visit prepares the phone; the browser keeps it for the next visit (OPFS).
* Android's disk changes are persisted as they are flushed. The shell queues a full
  browser save after Android data writes settle, app installs/launches, or display
  orientation changes; ordinary taps alone do not request a save. It also makes a
  periodic safety save every 5 minutes. Saves wait for 8 seconds of quiet and have a
  30-second minimum gap, so active touch/rendering is not interrupted. Each save
  replaces the previous one and leaves Android running. Successful saves are silent;
  a notice appears only if a save cannot run. The save stays in this browser/profile;
  it is separate from downloading a portable `.wasmdroid` copy.
* The release files in `android-web/data/` are already downloaded and were SHA-256
  checked. If that folder is emptied, run `npm run download` (about 2.1 GB) first.
* Keep the port at **8497**: the page's built-in relay address is
  `ws://127.0.0.1:8497/wisp/`. `PORT=...` works for the page itself, but in-phone
  internet is only wired to 8497.

## Screen size and CPUs

With no saved choice, the page uses the sharpest profile (**1440p**) and the most
CPUs available: **8 CPUs** on a machine with at least 8 hardware threads, otherwise
**4 CPUs**. Both choices are saved in the browser for later visits and can be
changed with URL parameters, which are removed from the address bar after saving:

| URL | Screen | CPUs |
| --- | --- | --- |
| `http://127.0.0.1:8497/` | 1440p (default) | 8 (or 4 on smaller machines) |
| `http://127.0.0.1:8497/?res=1440` | 1440 × 2560 | as above |
| `http://127.0.0.1:8497/?res=1080` | 1080 × 1920 | as above |
| `http://127.0.0.1:8497/?cpus=8` | as above | 8 CPUs |
| `http://127.0.0.1:8497/?cpus=4` | as above | 4 CPUs |

`boot-options.js` writes the two settings before the page module loads, so the
profile is chosen without needing the hidden settings panel. Changing the screen or
CPU count applies on the next page load / fresh Start.

## Controls

The phone screen is the only thing on the page; there is **no bottom bar or floating
toolbar**. Android's own navigation bar (Back, Home, Recents) is part of the
emulated screen. It is scaled to the largest size that fits the browser window while
preserving the Android display's exact aspect ratio. A portrait app therefore uses
the full available height in a wide window and leaves side bars; landscape uses the
full available width. Filling both dimensions for a mismatched aspect ratio would
require stretching or cropping, which this shell avoids.

* **Touch / click / drag** directly on the screen.
* **Right-click** = Back (Esc also works once the screen is focused).
* **Keyboard** types into Android once the screen is focused.
* **Mouse wheel** scrolls/swipes.
* **Drag and drop an app file anywhere on the page** to install it (`.apk`, `.apks`,
  `.xapk`, `.apkm`; a "Drop an APK" hint appears). There is no install button; drag
  and drop is the installer entry point.
* Install results appear in the page's small top-right toast; failures (for example
  a browser without WebGL2) appear in a card mirrored from the hidden page.

## Landscape apps

The saved phone boots with its display locked to portrait, and the emulator's raw
scanout stays a portrait 1440 × 2560 (or 1080 × 1920) framebuffer even after
Android rotates the guest display for a landscape app. The page's shell handles
this:

1. Once Android is running, `screen.js` runs `wm fixed-to-user-rotation disabled`
   so apps can request their own orientation (for example PPSSPP asks for
   landscape).
2. It watches Android's display rotation. Instead of polling constantly, it reads
   the rotation once, then only in a short burst after boot, a tap or frames
   starting, and with a slow 4-second safety check while an app is animating. When
   the phone is still, no shell commands run in the guest.
3. When Android reports rotation 1/3 (landscape), the `.android-frame` switches to
   the landscape aspect ratio and the portrait canvas is rotated 270°/90° so the
   landscape picture is upright and fills the frame. Rotation 2 is turned 180°.
   When the app returns to portrait, the frame switches back.
4. Touch coordinates are converted from the upright visible frame back into the
   raw portrait scanout for the current rotation, so buttons in landscape apps hit
   the right target.

## Touch latency and optimisations

* A transparent `.aw-touch` layer sits over the canvas while Android is running.
  `pointerdown` is sent to Android immediately (and `pointerrawupdate` in Chromium
  / `getCoalescedEvents()` elsewhere forwards uncollapsed move samples), bypassing
  the page's tap-probe path that otherwise does a full-canvas `getImageData`
  readback on a press.
* The overlay's box is cached per gesture, so a drag with many samples does no
  layout reads per sample.
* Before the page creates its 2D canvas context, `boot-options.js` asks for
  `{ alpha: false, desynchronized: true }` (honoured by Chromium; ignored safely by
  Firefox), and `screen.css` promotes the scanout canvas to its own compositing
  layer with `will-change: transform`.
* The rotation monitor avoids continuous `dumpsys` calls (see above), leaving all
  8 guest CPUs to Android while games run.
* 8-CPU snapshots are used on machines that can run them; 4-CPU snapshots remain
  available for smaller machines.

## APK compatibility

The underlying wasmdroid installer is untouched, so it accepts:

* single `.apk` files built for **arm64-v8a** (or apps with no native code — many
  F-Droid apps);
* app bundles: `.apks` (SAI / bundletool), `.xapk` with its game data, `.apkm`;
* files are installed with `cmd package install` and opened automatically.

Known limits of the emulator itself (not of this shell):

* arm64 only — 32-bit-only apps, x86 apps and `.aab` upload bundles are not installable;
* no Google Play services (microG is included, and Aurora Store works);
* no Vulkan / OpenGL ES newer than 3.0, no camera, GPS, calls or SMS;
* the page's own settings panel and other chrome are intentionally hidden.

## Folder layout

```
project folder/
  package.json            convenience `npm start` / `npm run download` launcher
  README.md               quick start
  android-web/            complete emulator project
    index.html            wasmdroid page + screen-shell links
    assets/               built JS/CSS/WASM (kernel, renderer, fonts, icons)
    _android/             wasmdroid's Android kernel (WebAssembly)
    lineage/              snapshot manifests / profile metadata (1080 and 1440)
    data/                 Android image and all CPU/resolution snapshots
    boot-options.js       early resolution/CPU choice and canvas hint
    screen.css            aspect-fit layout, landscape rotation, no chrome
    screen.js             autosave, touch, rotation, drop hint, error mirror
    server.mjs            localhost server and profile file mapping
    download-data.mjs     fetches and verifies all nine data files
    local/                static/range server and Wisp relay helpers
    worker/               local Worker/file/share helpers
    package.json          can run server/download from inside this folder
    README.md, LICENSE    full documentation and license
    _headers, licenses.md static headers and third-party notices
```

All runtime code and Android data live inside `android-web/`. The project-root
`package.json` is only a convenience launcher, so `npm start` works from the root.

## How it works

* The kernel and Android userspace run locally in WebAssembly; graphics are drawn
  through virgl + WebGL2 onto the `<canvas id="fb">`, sized by the selected profile
  (1440 × 2560 or 1080 × 1920).
* `screen.css` hides every direct child of `#android` except `#left` and `#toast`,
  makes `#left` a fixed full-viewport container, and sizes `.android-frame` to the
  largest aspect-correct fit inside the viewport using container query units. In
  portrait the frame is `min(100cqw, 100cqh * 1440 / 2560)` (or `1080 / 1920`);
  after a landscape rotation the aspect flips to 16:9 and the canvas is turned
  upright. Black letterboxing is used when the window shape differs.
* `screen.js` does not modify the emulator's boot, restore or APK installer. It
  drives the guest's display rotation, forwards input directly to the guest's
  evdev touchscreen, mirrors `#android-error`, and adds the drag-and-drop hint.
  The emulator itself remains the official wasmdroid page underneath.

## Credits & license

* [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid) by Aditya Salunkhe — MIT,
  release `v0.0.1` page and data files.
* [unkernel](https://github.com/pi0/unkernel) by Pooya Parsa — the Linux kernel in
  WebAssembly and the emulator runtime.
* LineageOS, Mesa/virglrenderer, microG and the other bundled components are credited
  in `android-web/licenses.md`.
* wasmdroid is an independent project, not affiliated with Google LLC or the
  LineageOS project. Android and Google Play are trademarks of Google LLC.
