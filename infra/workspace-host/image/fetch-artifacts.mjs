// Run on a Firecracker host (root, from host-setup.sh): downloads the guest kernel and base image the manifest names,
// if the host does not have that version yet. The image is zstd compressed on S3 and expanded sparse next to the kernel.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fetchPlan, objectUrl, parseManifest } from "./artifacts.mjs";
import { downloadObject, instanceCredentials } from "./s3-get.mjs";
import { ARTIFACTS, HOST_PATHS, artifactsFor, detectArch } from "./spec.mjs";

const MARKER = `${HOST_PATHS.images}/version`;

async function main() {
	// This host's architecture (YTIMESY_FC_ARCH, else the CPU Node runs on) picks the manifest and the folder it names.
	const arch = detectArch();
	mkdirSync(HOST_PATHS.images, { recursive: true });
	const credentials = await instanceCredentials();
	const get = async (key, target, sha256) => {
		const where = objectUrl(key);
		return downloadObject({ ...where, region: ARTIFACTS.region, credentials, target, sha256 });
	};
	const manifestPath = `${HOST_PATHS.images}/latest.json`;
	await get(artifactsFor(arch).manifestKey, manifestPath);
	const manifest = parseManifest(readFileSync(manifestPath, "utf8"), arch);
	const installed = existsSync(MARKER) ? readFileSync(MARKER, "utf8").trim() : null;
	for (const step of fetchPlan(manifest, installed)) {
		const download = `${step.target}.download`;
		await get(step.key, download, step.sha256);
		if (step.decompress) {
			// --sparse keeps the unwritten blocks of the 8 GiB image unallocated.
			execFileSync("zstd", ["-d", "-f", "--sparse", "-o", `${step.target}.new`, download], { stdio: "inherit" });
			rmSync(download, { force: true });
			renameSync(`${step.target}.new`, step.target);
		} else {
			renameSync(download, step.target);
		}
		console.log(`fetched ${step.name} (${step.key})`);
	}
	writeFileSync(MARKER, `${manifest.version}\n`);
	console.log(`guest artifacts at ${manifest.version} (${arch})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().catch((error) => {
		console.error(`fetch-artifacts: ${error.message}`);
		process.exit(1);
	});
}
