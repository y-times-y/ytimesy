// Checks a built guest disk image against spec.mjs ROOTFS_REQUIRED with debugfs (no mount, no root needed).
import { execFileSync } from "node:child_process";
import { ROOTFS_REQUIRED } from "./spec.mjs";

const debugfs = (image, request) => execFileSync("debugfs", ["-R", request, image], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The problems found, as strings; `run(image, request)` is debugfs, injectable. */
export function verifyImage(image, run = debugfs) {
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
	return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const image = process.argv[2];
	if (!image) throw new Error("usage: node verify-image.mjs IMAGE.ext4");
	const problems = verifyImage(image);
	if (problems.length) {
		console.error(problems.join("\n"));
		process.exit(1);
	}
	console.log(`${image}: every required path is present.`);
}
