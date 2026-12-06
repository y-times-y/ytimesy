// The published guest artifacts: what latest.json says and what a host still has to fetch.
import { ARTIFACTS, HOST_PATHS } from "./spec.mjs";

/** latest.json: { version, kernel: { key, sha256 }, image: { key, sha256, bytes, compression: "zstd" } } */
export function parseManifest(text) {
	const manifest = JSON.parse(text);
	for (const part of ["kernel", "image"]) {
		const entry = manifest[part];
		if (!entry || typeof entry.key !== "string" || !entry.key.startsWith(ARTIFACTS.prefix) || !/^[0-9a-f]{64}$/.test(entry.sha256 ?? ""))
			throw new Error(`The guest manifest's ${part} entry is not under ${ARTIFACTS.prefix} with a sha256.`);
	}
	if (typeof manifest.version !== "string" || !/^[0-9a-f]{12}$/.test(manifest.version)) throw new Error("The guest manifest has no 12-hex version.");
	if (manifest.image.compression !== "zstd") throw new Error("The guest image must be zstd compressed.");
	return manifest;
}

/** What to download for a host that has `installed` (the version it last completed): nothing when equal. */
export function fetchPlan(manifest, installed) {
	if (installed === manifest.version) return [];
	return [
		{ name: "kernel", key: manifest.kernel.key, sha256: manifest.kernel.sha256, target: HOST_PATHS.kernel, decompress: false },
		{ name: "image", key: manifest.image.key, sha256: manifest.image.sha256, target: HOST_PATHS.baseImage, decompress: true },
	];
}

export const objectUrl = (key) => ({
	host: `${ARTIFACTS.bucket}.s3.${ARTIFACTS.region}.amazonaws.com`,
	path: `/${key}`,
	url: `https://${ARTIFACTS.bucket}.s3.${ARTIFACTS.region}.amazonaws.com/${key.split("/").map(encodeURIComponent).join("/")}`,
});
