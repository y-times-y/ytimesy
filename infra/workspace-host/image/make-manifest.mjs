// Writes the manifest a host reads (artifacts.mjs parseManifest) from the built files' checksums.
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { artifactsFor, detectArch, normalizeArch } from "./spec.mjs";

/** x86_64 builds are exactly what they always were; an aarch64 build says so and lives in the arm folder (its own version). */
export function buildManifest({ kernelSha256, imageSha256, imageBytes, arch = "x86_64" }) {
	const name = normalizeArch(arch);
	const { prefix } = artifactsFor(name);
	const seed = name === "x86_64" ? `${kernelSha256}:${imageSha256}` : `${name}:${kernelSha256}:${imageSha256}`;
	const version = createHash("sha256").update(seed).digest("hex").slice(0, 12);
	const files = {
		kernel: { key: `${prefix}${version}/vmlinux`, sha256: kernelSha256 },
		image: { key: `${prefix}${version}/base.ext4.zst`, sha256: imageSha256, bytes: imageBytes, compression: "zstd" },
	};
	return name === "x86_64" ? { version, ...files } : { version, arch: name, ...files };
}

const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

if (import.meta.url === `file://${process.argv[1]}`) {
	const [kernel, image, out] = process.argv.slice(2);
	if (!kernel || !image || !out) throw new Error("usage: [YTIMESY_FC_ARCH=aarch64] node make-manifest.mjs vmlinux base.ext4.zst latest.json");
	const manifest = buildManifest({ kernelSha256: sha256File(kernel), imageSha256: sha256File(image), imageBytes: statSync(image).size, arch: detectArch() });
	writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
	console.log(manifest.version);
}
