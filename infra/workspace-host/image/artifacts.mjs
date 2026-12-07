// The published guest artifacts: what latest.json says and what a host still has to fetch.
import { ARTIFACTS, HOST_PATHS, artifactsFor, normalizeArch } from "./spec.mjs";

/**
 * latest.json: { version, arch?, kernel: { key, sha256 }, image: { key, sha256, bytes, compression: "zstd" } }.
 * `arch` is the host's architecture (default x86_64, whose manifest has no arch field and lives under workspace-host-fc/);
 * an aarch64 manifest says "aarch64" and keeps its files under workspace-host-fc/aarch64/. A host refuses the other
 * architecture's manifest, so an arm guest image can never be booted on an x86 host or the other way round.
 */
export function parseManifest(text, arch = "x86_64") {
	const name = normalizeArch(arch);
	const { prefix } = artifactsFor(name);
	const manifest = JSON.parse(text);
	const claimed = manifest.arch === undefined ? "x86_64" : manifest.arch;
	if (claimed !== name) throw new Error(`The guest manifest is for the ${claimed} architecture, this host is ${name}.`);
	for (const part of ["kernel", "image"]) {
		const entry = manifest[part];
		const keyOk = entry && typeof entry.key === "string" && entry.key.startsWith(prefix) && (name !== "x86_64" || !entry.key.startsWith(artifactsFor("aarch64").prefix));
		if (!keyOk || !/^[0-9a-f]{64}$/.test(entry.sha256 ?? ""))
			throw new Error(`The guest manifest's ${part} entry is not under ${prefix} (${name}) with a sha256.`);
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
