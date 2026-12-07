// Checks a built guest disk image against spec.mjs ROOTFS_REQUIRED with debugfs (no mount, no root needed).
import { execFileSync } from "node:child_process";
import { ELF_MACHINE, ROOTFS_REQUIRED, normalizeArch } from "./spec.mjs";

const debugfs = (image, request) => execFileSync("debugfs", ["-R", request, image], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** A file of the image as bytes (debugfs cat), for the ELF check. */
const debugfsBytes = (image, path) => execFileSync("debugfs", ["-R", `cat ${path}`, image], { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
/** A small program every image has: its ELF header says which CPU the whole image was built for. */
const PROBE_PROGRAM = "/usr/bin/tar";

/**
 * The problems found, as strings; `run(image, request)` is debugfs, injectable. With `arch` the image's own programs must
 * be built for it too (an x86_64 root disk booted by an arm64 guest kernel dies silently): `readBinary(image, path)`.
 */
export function verifyImage(image, run = debugfs, { arch, readBinary = debugfsBytes } = {}) {
	const problems = [];
	const exists = (path, type) => {
		try {
			return new RegExp(`Type: ${type}`).test(run(image, `stat ${path}`));
		} catch {
			return false;
		}
	};
	for (const path of ROOTFS_REQUIRED.files) {
		// A symlink (/bin/bash, /bin/ip under usrmerge) counts: stat follows nothing, so accept symlink or regular.
		if (!exists(path, "regular") && !exists(path, "symlink")) problems.push(`missing file ${path}`);
	}
	for (const path of ROOTFS_REQUIRED.directories) if (!exists(path, "directory") && !exists(path, "symlink")) problems.push(`missing directory ${path}`);
	let passwd = "";
	try {
		passwd = run(image, "cat /etc/passwd");
	} catch {}
	for (const pattern of ROOTFS_REQUIRED.passwd) if (!passwd.split("\n").some((line) => pattern.test(line))) problems.push(`/etc/passwd has no line like ${pattern}`);
	if (arch) {
		const wanted = normalizeArch(arch);
		try {
			const header = readBinary(image, PROBE_PROGRAM);
			if (header.length < 20 || header.toString("latin1", 0, 4) !== "\x7fELF") problems.push(`${PROBE_PROGRAM} is not an ELF program`);
			else if (header.readUInt16LE(18) !== ELF_MACHINE[wanted]) {
				const found = Object.entries(ELF_MACHINE).find(([, machine]) => machine === header.readUInt16LE(18))?.[0] ?? `machine ${header.readUInt16LE(18)}`;
				problems.push(`the image's programs are for ${found}, not ${wanted}`);
			}
		} catch (error) {
			problems.push(`could not read ${PROBE_PROGRAM} to check its architecture: ${error.message}`);
		}
	}
	return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const image = process.argv[2];
	if (!image) throw new Error("usage: node verify-image.mjs IMAGE.ext4 [x86_64|aarch64]");
	const problems = verifyImage(image, debugfs, { arch: process.argv[3] });
	if (problems.length) {
		console.error(problems.join("\n"));
		process.exit(1);
	}
	console.log(`${image}: every required path is present.`);
}
