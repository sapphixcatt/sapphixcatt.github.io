// SPDX-License-Identifier: MIT
// Serves the screen-only wasmdroid page locally on http://127.0.0.1:8497
//   android-web/  the complete project: page, data, server, download tool,
//                 and local/worker helpers
//
// Usage from the project folder: npm start
// Or from this folder: node server.mjs   (Ctrl+C stops it)
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serveLocal } from "./local/serve-local.mjs";
import { fileBucket } from "./worker/file-bucket.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE = ROOT;
const DATA = path.join(ROOT, "data");
const PORT = Number(process.env.PORT ?? 8497);
const HOST = "127.0.0.1";

// Release v0.0.1 files (android-web/data/): the Android 17 (LineageOS 24) system image and
// the saved phones for both screen sizes (1080x1920 and 1440x2560) and CPU
// counts (4 and 8), so the page can use 1440p and as many CPUs as the machine
// offers.
const FILES = {
	image: "android-25b3694716302df8.erofs",
	home1080x4: "set-1080-4cpus-home.kwsnap.gz",
	data1080x4: "set-1080-4cpus-data.kwsparse.gz",
	home1080x8: "set-1080-8cpus-home.kwsnap.gz",
	data1080x8: "set-1080-8cpus-data.kwsparse.gz",
	home1440x4: "set-1440-4cpus-home.kwsnap.gz",
	data1440x4: "set-1440-4cpus-data.kwsparse.gz",
	home1440x8: "set-1440-8cpus-home.kwsnap.gz",
	data1440x8: "set-1440-8cpus-data.kwsparse.gz",
};

const missing = Object.values(FILES).filter((f) => !existsSync(path.join(DATA, f)));
if (missing.length) {
	console.error(`Missing files in data/: ${missing.join(", ")}\nRun "node download-data.mjs" first to download and verify them.`);
	process.exit(1);
}

// Map the paths the wasmdroid page asks for onto the release files.
const SET_FILES = {
	"lineage/v6/1080/light/home.kwsnap.gz": FILES.home1080x4,
	"lineage/v6/1080/light/data.kwsparse.gz": FILES.data1080x4,
	"lineage/v6/1080/light-8/home.kwsnap.gz": FILES.home1080x8,
	"lineage/v6/1080/light-8/data.kwsparse.gz": FILES.data1080x8,
	"lineage/v6/1440/light/home.kwsnap.gz": FILES.home1440x4,
	"lineage/v6/1440/light/data.kwsparse.gz": FILES.data1440x4,
	"lineage/v6/1440/light-8/home.kwsnap.gz": FILES.home1440x8,
	"lineage/v6/1440/light-8/data.kwsparse.gz": FILES.data1440x8,
};

const bucket = fileBucket((key) => {
	if (/^distros\/android(-[0-9a-f]{16})?\.erofs$/.test(key)) return path.join(DATA, FILES.image);
	const hit = SET_FILES[key];
	return hit ? path.join(DATA, hit) : null;
});

try {
	await serveLocal({ site: SITE, port: PORT, bucket });
} catch (e) {
	if (e.code === "EADDRINUSE") {
		console.error(`127.0.0.1:${PORT} is already in use. Stop the other server or run PORT=8498 node server.mjs.`);
		process.exit(1);
	}
	throw e;
}

console.log(`\n  Android in your browser:  http://${HOST}:${PORT}\n`);
console.log("  Open it in Chrome, Edge, Firefox or Opera (WebGL2 + JSPI required).");
console.log("  Only http://127.0.0.1 is accepted (secure context). Ctrl+C stops the server.\n");

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
