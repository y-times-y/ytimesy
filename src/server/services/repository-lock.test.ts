import { execFile } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositoryLock } from "./repository-lock";

const run = promisify(execFile);
const lock = repositoryLock("test");

let common: string;
beforeEach(() => {
	common = mkdtempSync(join(tmpdir(), "repository-lock-"));
});
afterEach(() => rmSync(common, { recursive: true, force: true }));

const locked = (body: string[], path = process.env.PATH) =>
	run(
		"bash",
		[
			"-c",
			[
				"set -e",
				`common=${common}`,
				...lock.take,
				...body,
				...lock.release,
			].join("\n"),
		],
		{ env: { ...process.env, PATH: path } },
	);

describe("a repository's lock", () => {
	it("lets one command in at a time even where mkdir tells two that they made the same folder", async () => {
		// Ubuntu 26.04's mkdir can report success for a folder another made.
		const bin = join(common, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "mkdir"), "#!/bin/sh\nexit 0\n");
		chmodSync(join(bin, "mkdir"), 0o755);
		const log = join(common, "log");
		await Promise.all(
			Array.from({ length: 5 }, () =>
				locked(
					[`echo in >>${log}`, "sleep 0.1", `echo out >>${log}`],
					`${bin}:${process.env.PATH}`,
				),
			),
		);
		expect(readFileSync(log, "utf8")).toBe("in\nout\n".repeat(5));
	});

	it("is free again after a command that failed inside it", async () => {
		await expect(locked(["exit 3"])).rejects.toMatchObject({ code: 3 });
		await expect(locked(["true"])).resolves.toBeDefined();
	});

	it("expires when a killed command left it", async () => {
		await run("bash", [
			"-c",
			[`common=${common}`, ...lock.take, "trap - EXIT"].join("\n"),
		]);
		const left = join(common, "ytimesy-test.lockfile");
		expect(existsSync(left)).toBe(true);
		const old = new Date(Date.now() - 4 * 60_000);
		utimesSync(left, old, old);
		await expect(locked(["true"])).resolves.toBeDefined();
		expect(existsSync(left)).toBe(false);
	});
});
