import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	DISK_FULL_MESSAGE,
	isWorkspaceDiskFull,
	keepDiskReserveShell,
	saysDiskFull,
	WorkspaceDiskFull,
	withDiskReserve,
} from "./workspace-disk";

let directory: string;
let reserve: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "disk-reserve-"));
	reserve = join(directory, "reserve");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** A guest whose disk reports `freeMb` free, in ext4's 4 KiB blocks. */
function guestWithFree(freeMb: number | "unknown") {
	const bin = join(directory, "bin");
	rmSync(bin, { recursive: true, force: true });
	spawnSync("mkdir", [bin]);
	const answer =
		freeMb === "unknown" ? "exit 1" : `echo '${freeMb * 256}*4096'`;
	writeFileSync(join(bin, "stat"), `#!/bin/sh\n${answer}\n`);
	writeFileSync(join(bin, "fallocate"), '#!/bin/sh\necho "$2" > "$3"\n');
	writeFileSync(join(bin, "findmnt"), "#!/bin/sh\necho /dev/vda\n");
	writeFileSync(
		join(bin, "sudo"),
		`#!/bin/sh\nprintf "%s\\n" "$*" >> ${join(directory, "as-root")}\n`,
	);
	for (const name of ["stat", "fallocate", "findmnt", "sudo"])
		chmodSync(join(bin, name), 0o755);
	return (command: string, input = "") =>
		spawnSync("sh", ["-c", command], {
			input,
			encoding: "utf8",
			env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
		});
}

describe("a machine's disk reserve", () => {
	it("is made once there is room, and left alone after that", () => {
		const guest = guestWithFree(4_000);
		expect(guest(keepDiskReserveShell(reserve)).status).toBe(0);
		const made = statSync(reserve).mtimeMs;
		guest(keepDiskReserveShell(reserve));
		expect(statSync(reserve).mtimeMs).toBe(made);
	});

	it.each([500, "unknown"] as const)(
		"is not made, and nothing fails, with %s MB free",
		(free) => {
			const kept = guestWithFree(free)(keepDiskReserveShell(reserve));
			expect(kept).toMatchObject({ status: 0, stdout: "", stderr: "" });
			expect(existsSync(reserve)).toBe(false);
		},
	);

	it("goes back to a full disk before the command runs", () => {
		writeFileSync(reserve, "");
		const ran = guestWithFree(0)(
			withDiskReserve(`[ -e ${reserve} ] || echo freed`, reserve),
		);
		expect(ran.stdout).toBe("freed\n");
	});

	it("goes to the chat's user when a file of root's took root's part of the disk too", () => {
		writeFileSync(reserve, "");
		guestWithFree(0)(withDiskReserve(":", reserve));
		expect(readFileSync(join(directory, "as-root"), "utf8")).toBe(
			"-n tune2fs -r 0 /dev/vda\n",
		);
	});

	it.each([300, "unknown"] as const)(
		"stays with %s MB free, and the command keeps its input, output and status",
		(free) => {
			writeFileSync(reserve, "");
			const ran = guestWithFree(free)(
				withDiskReserve("cat; echo oops >&2; exit 7", reserve),
				"typed",
			);
			expect(ran).toMatchObject({
				status: 7,
				stdout: "typed",
				stderr: "oops\n",
			});
			expect(existsSync(reserve)).toBe(true);
			expect(existsSync(join(directory, "as-root"))).toBe(false);
		},
	);
});

it("recognises a full disk in a command's output, and its error however it is wrapped", () => {
	expect(saysDiskFull("sh: 1: cannot create x: No space left on device")).toBe(
		true,
	);
	expect(saysDiskFull("fatal: could not lock config file")).toBe(false);
	const wrapped = new Error("An error occurred", {
		cause: new WorkspaceDiskFull(),
	});
	expect(isWorkspaceDiskFull(wrapped)).toBe(true);
	expect(isWorkspaceDiskFull(new Error(DISK_FULL_MESSAGE))).toBe(true);
	expect(isWorkspaceDiskFull(new Error("other"))).toBe(false);
});
