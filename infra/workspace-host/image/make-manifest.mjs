// Writes the manifest a host reads (artifacts.mjs parseManifest) from the built files' checksums.
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { ARTIFACTS } from "./spec.mjs";

export function buildManifest({ kernelSha256, imageSha256, imageBytes }) {
	const version = createHash("sha256").update(`${kernelSha256}:${imageSha256}`).digest("hex").slice(0, 12);
	return {
		version,
		kernel: { key: `${ARTIFACTS.prefix}${version}/vmlinux`, sha256: kernelSha256 },
		image: { key: `${ARTIFACTS.prefix}${version}/base.ext4.zst`, sha256: imageSha256, bytes: imageBytes, compression: "zstd" },
	};
}

const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

if (import.meta.url === `file://${process.argv[1]}`) {
	const [kernel, image, out] = process.argv.slice(2);
	if (!kernel || !image || !out) throw new Error("usage: node make-manifest.mjs vmlinux base.ext4.zst latest.json");
	const manifest = buildManifest({ kernelSha256: sha256File(kernel), imageSha256: sha256File(image), imageBytes: statSync(image).size });
	writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
	console.log(manifest.version);
}
