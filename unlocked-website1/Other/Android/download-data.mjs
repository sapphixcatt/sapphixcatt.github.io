// SPDX-License-Identifier: MIT
// Downloads the release files server.mjs needs into data/ and verifies each
// SHA-256. Existing files that already match are kept.
// Usage: node download-data.mjs
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, "data");
const BASE = "https://github.com/Aditya1404Sal/wasmdroid/releases/download/v0.0.1/";
const LFS_ANDROID_DIR = "/Git-LFS/android/";
const FILES = [
	{ name: "android-25b3694716302df8.erofs", url: `${LFS_ANDROID_DIR}android-25b3694716302df8.erofs`, size: 983195648, sha256: "25b3694716302df89192b2b07dece3faf82a100e4ef8aae6566af6a4d2309847" },
	{ name: "set-1080-4cpus-home.kwsnap.gz", url: `${LFS_ANDROID_DIR}set-1080-4cpus-home.kwsnap.gz`, size: 289305143, sha256: "eb1409b302f4ab9e2d26272f77e966f9b54f9d68add52155355760f7b57efd75" },
	{ name: "set-1080-4cpus-data.kwsparse.gz", size: 6567882, sha256: "e69b43ec7cd46cc08014bd95b0d4f56591ec884717bd6e17eaaccc54fcea2578" },
	{ name: "set-1080-8cpus-home.kwsnap.gz", url: `${LFS_ANDROID_DIR}set-1080-8cpus-home.kwsnap.gz`, size: 292442655, sha256: "dcd74a066264f91d79fea85b61b8146a2863d19ea3e0fbac7cee0bf8e3a325f0" },
	{ name: "set-1080-8cpus-data.kwsparse.gz", size: 6520172, sha256: "06183d257cca7df524105eda36b74447dee0c4fe51e6cc1af076fcf001de94d9" },
	{ name: "set-1440-4cpus-home.kwsnap.gz", url: `${LFS_ANDROID_DIR}set-1440-4cpus-home.kwsnap.gz`, size: 263815941, sha256: "f3f04bd6ef1d9f710666dff11958c15ad09343cac5464167407ac14444a4130e" },
	{ name: "set-1440-4cpus-data.kwsparse.gz", size: 6854511, sha256: "33a281d8a633e955e0f0d1e75e063cdfffca5e402840fd21dc27fd6c3e65643a" },
	{ name: "set-1440-8cpus-home.kwsnap.gz", url: `${LFS_ANDROID_DIR}set-1440-8cpus-home.kwsnap.gz`, size: 270828237, sha256: "1e8b774890e34ec8bae4151495a6006b882c9fb8d19a3c4b8939d18311b0ab97" },
	{ name: "set-1440-8cpus-data.kwsparse.gz", size: 6812938, sha256: "012bfe7565cc9406607328b30f480997230463fbf9ce8cbd2220eb20323ae7b8" },
];

mkdirSync(DATA, { recursive: true });

const sha256 = (file) =>
	new Promise((resolve, reject) => {
		const h = createHash("sha256");
		createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
	});

const mb = (n) => `${(n / 1e6).toFixed(0)} MB`;

for (const f of FILES) {
	const dest = path.join(DATA, f.name);
	if (existsSync(dest) && statSync(dest).size === f.size && (await sha256(dest)) === f.sha256) {
		console.log(`have    ${f.name} (${mb(f.size)})`);
		continue;
	}
	const part = `${dest}.part`;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const from = existsSync(part) ? statSync(part).size : 0;
		try {
			const res = await fetch(f.url ?? (BASE + f.name), from ? { headers: { range: `bytes=${from}-` } } : {});
			if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
			if (from && res.status !== 206) rmSync(part, { force: true });
			await pipeline(Readable.fromWeb(res.body), createWriteStream(part, { flags: existsSync(part) && from ? "a" : "w" }));
			if (statSync(part).size !== f.size) throw new Error(`got ${statSync(part).size} of ${f.size} bytes`);
			const got = await sha256(part);
			if (got !== f.sha256) {
				rmSync(part, { force: true });
				throw new Error("SHA-256 mismatch (file deleted)");
			}
			renameSync(part, dest);
			console.log(`fetched ${f.name} (${mb(f.size)})`);
			break;
		} catch (e) {
			console.error(`  ${f.name}: ${e.message}${attempt < 3 ? " — retrying" : ""}`);
			if (attempt === 3) process.exit(1);
		}
	}
}
console.log("\nAll data files are present and verified. Start with: node server.mjs");