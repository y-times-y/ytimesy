import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { MEMORY_KILL_LINE } from "#/domain/background-command";
import { INSTALL_STATE_PATH } from "#/domain/fresh-machine-setup";
import { HEAVY_SLOTS_DIRECTORY, OPEN_HEAVY_SLOTS } from "#/domain/heavy-jobs";
import { WorkspaceId } from "#/domain/ids";
import { SOURCE_AGENT_SECRETS } from "#/domain/project-secret";
import {
	COMMAND_RUN_SCRIPT,
	scopedShellCommand,
	stopApiTurnCommands,
} from "./api-command-scope";
import type { WorkspaceMachines } from "./workspace-machines";

const run = promisify(execFile);
it.runIf(process.platform === "linux")(
	"captures noninteractive output without inherited forced color",
	async () => {
		const turnId = crypto.randomUUID();
		try {
			const result = await run(
				"bash",
				[
					"-lc",
					scopedShellCommand({
						turnId,
						cwd: "/tmp",
						command:
							'python3 -c \'import os; print(os.environ.get("NO_COLOR"), os.environ.get("FORCE_COLOR"), os.environ.get("TERM"))\'',
						seconds: 5,
					}),
				],
				{ env: { ...process.env, FORCE_COLOR: "1" } },
			);
			expect(result.stdout.trim()).toBe("1 None dumb");
		} finally {
			await rm(`/tmp/ytimesy-api-command-scopes/${turnId}`, {
				recursive: true,
				force: true,
			});
		}
	},
);
it("rejects a command scope that could escape its own directory", () => {
	expect(() =>
		scopedShellCommand({
			turnId: "../other",
			cwd: "/tmp",
			command: "true",
			seconds: 1,
		}),
	).toThrow("scope");
});
it.runIf(process.platform === "linux")(
	"stops a TERM-resistant command and rejects late starts in that turn",
	async () => {
		const turnId = crypto.randomUUID();
		const cwd = await mkdtemp(join(tmpdir(), "ytimesy-scoped-command-"));
		const workspace = {
			vm: WorkspaceId("fixture"),
			cwd,
			machines: {
				exec: async (_vm: string, command: string) => {
					try {
						const value = await run("bash", ["-lc", command]);
						return { exitCode: 0, stdout: value.stdout, stderr: value.stderr };
					} catch (error) {
						const value = error as {
							code: number;
							stdout: string;
							stderr: string;
						};
						return {
							exitCode: value.code,
							stdout: value.stdout,
							stderr: value.stderr,
						};
					}
				},
			} as unknown as WorkspaceMachines,
		};
		let command: Promise<unknown> | undefined;
		try {
			command = run("bash", [
				"-lc",
				scopedShellCommand({
					turnId,
					cwd,
					command:
						"trap '' TERM; while true; do printf x >> ticks; sleep .05; done",
					seconds: 30,
				}),
			]).catch(() => {});
			// Only that the command started matters here, not how fast: a login
			// shell on a busy machine can take over a second to reach its first tick.
			await vi.waitFor(
				async () =>
					expect(
						(await readFile(join(cwd, "ticks"), "utf8")).length,
					).toBeGreaterThan(0),
				{ timeout: 8_000 },
			);
			await stopApiTurnCommands(workspace, turnId);
			await command;
			const stopped = await readFile(join(cwd, "ticks"), "utf8");
			await new Promise((resolve) => setTimeout(resolve, 150));
			expect(await readFile(join(cwd, "ticks"), "utf8")).toBe(stopped);
			expect(
				(
					await workspace.machines.exec(
						workspace.vm,
						scopedShellCommand({
							turnId,
							cwd,
							command: "printf bad >> ticks",
							seconds: 5,
						}),
						10_000,
					)
				).exitCode,
			).toBe(130);
		} finally {
			await stopApiTurnCommands(workspace, turnId);
			await command;
			await rm(cwd, { recursive: true, force: true });
			await rm(`/tmp/ytimesy-api-command-scopes/${turnId}`, {
				recursive: true,
				force: true,
			});
		}
	},
	20_000,
);

it("keeps quote-heavy scripts linear in size through nested shell layers", () => {
	// A Python heredoc full of single quotes, like the agent's scripts.
	const script = `python3 - <<'PY'\n${"print('a', 'b', {'k': 'v'})\n".repeat(120)}PY`;
	const scoped = scopedShellCommand({
		turnId: crypto.randomUUID(),
		cwd: "/app",
		command: script,
		seconds: 30,
	});
	// Wrap it the way tmux, bash -lc and docker exec do: quote it twice more.
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	const nested = quote(quote(scoped));
	// The script travels base64-encoded after the env-file loader line.
	expect(scoped).toContain(
		Buffer.from(`${SOURCE_AGENT_SECRETS}\n${script}`).toString("base64"),
	);
	expect(nested.length).toBeLessThan(scoped.length * 2);
	expect(nested.length).toBeLessThan(script.length * 4 + 8_000);
});

it.runIf(process.platform === "linux")(
	"is the first thing the kernel kills when the machine runs out of memory",
	async () => {
		const turnId = crypto.randomUUID();
		try {
			const own = Number(await readFile("/proc/self/oom_score_adj", "utf8"));
			const result = await run("bash", [
				"-lc",
				scopedShellCommand({
					turnId,
					cwd: "/tmp",
					// A child of the command's shell: builds are never the shell itself.
					command: "bash -c 'cat /proc/self/oom_score_adj'",
					seconds: 5,
				}),
			]);
			expect(Number(result.stdout.trim())).toBe(Math.max(500, own));
		} finally {
			await rm(`/tmp/ytimesy-api-command-scopes/${turnId}`, {
				recursive: true,
				force: true,
			});
		}
	},
);

it.runIf(process.platform === "linux")(
	"on a shared machine heavy commands take turns and light ones do not wait",
	async () => {
		const turnId = crypto.randomUUID();
		const cwd = await mkdtemp(join(tmpdir(), "ytimesy-heavy-"));
		const start = (command: string) =>
			run("bash", [
				"-lc",
				scopedShellCommand({ turnId, cwd, command, seconds: 30 }),
			]);
		await rm(HEAVY_SLOTS_DIRECTORY, { recursive: true, force: true });
		try {
			await run("bash", ["-ec", OPEN_HEAVY_SLOTS]);
			// Room for one, whatever this machine's size.
			await run("bash", [
				"-c",
				`find ${HEAVY_SLOTS_DIRECTORY} -type f ! -name slot-1 -delete`,
			]);
			await writeFile(
				join(cwd, "Makefile"),
				"all:\n\t@echo start >>log; sleep 1.5; echo end >>log\n",
			);
			const heavy = [start("make"), start("make")];
			await new Promise((resolve) => setTimeout(resolve, 500));
			await start("echo light >>log");
			const results = await Promise.all(heavy);
			expect(await readFile(join(cwd, "log"), "utf8")).toBe(
				"start\nlight\nend\nstart\nend\n",
			);
			expect(results.map((result) => result.stderr).join("")).toContain(
				"other heavy commands on this shared machine",
			);
		} finally {
			for (const path of [
				HEAVY_SLOTS_DIRECTORY,
				cwd,
				`/tmp/ytimesy-api-command-scopes/${turnId}`,
			])
				await rm(path, { recursive: true, force: true });
		}
	},
	20_000,
);

it.each([
	["the kernel's own count rose while it ran", 1, true],
	["somebody ended it with kill -9", 0, false],
])(
	"exit 137 names memory for certain only when %s",
	async (_why, kills, certain) => {
		const directory = await mkdtemp(join(tmpdir(), "ytimesy-oom-"));
		try {
			const count = join(directory, "vmstat");
			await writeFile(count, "pgfault 9\noom_kill 3\n");
			const command = `printf 'pgfault 9\\noom_kill ${3 + kills}\\n' > ${count}; kill -9 $$`;
			const failure = await run("python3", [
				"-c",
				COMMAND_RUN_SCRIPT.replace("/proc/vmstat", count),
				directory,
				"c1",
				directory,
				Buffer.from(command).toString("base64"),
				"20",
			]).then(
				() => null,
				(error: { code: number; stderr: string }) => error,
			);
			expect(failure?.code).toBe(137);
			expect(failure?.stderr.includes(MEMORY_KILL_LINE)).toBe(certain);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

it("names memory when only a part of a longer command was killed for it", async () => {
	const directory = await mkdtemp(join(tmpdir(), "ytimesy-oom-"));
	try {
		const count = join(directory, "vmstat");
		await writeFile(count, "pgfault 9\noom_kill 3\n");
		// A type check inside a script: the kill ends it, the line goes on and ends well.
		const command = `printf 'pgfault 9\\noom_kill 4\\n' > ${count}; bash -c 'kill -9 $$'; echo "EXIT=$?"`;
		const result = await run("python3", [
			"-c",
			COMMAND_RUN_SCRIPT.replace("/proc/vmstat", count),
			directory,
			"c1",
			directory,
			Buffer.from(command).toString("base64"),
			"20",
		]);
		expect(result.stdout).toContain("EXIT=137");
		expect(result.stderr).toContain(MEMORY_KILL_LINE);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

describe("a command while the project's packages are installing", () => {
	/** One command run by the wrapper with its own install state file. */
	async function machine(state: string | null) {
		const directory = await mkdtemp(join(tmpdir(), "ytimesy-install-"));
		const file = join(directory, "install");
		if (state !== null) await writeFile(file, state);
		const command = (text: string, ...flags: string[]) =>
			run("python3", [
				"-c",
				COMMAND_RUN_SCRIPT.replaceAll(INSTALL_STATE_PATH, file),
				join(directory, "scope"),
				crypto.randomUUID(),
				directory,
				Buffer.from(text).toString("base64"),
				"20",
				...flags,
			]).catch((error: { stdout: string; stderr: string }) => error);
		return {
			file,
			agent: (text: string) => command(text, "agent"),
			own: (text: string) => command(text),
			remove: () => rm(directory, { recursive: true, force: true }),
		};
	}
	const running = `running ${process.pid}\n`;

	it.each([
		["its install has not started yet", "starting\n"],
		["its install runs", running],
	])("tells the agent at its first command when %s", async (_when, state) => {
		const vm = await machine(state);
		try {
			// The check's own failure hides behind a good exit code (2026-12-31).
			const first = await vm.agent('tsr-not-there; echo "EXIT=$?"');
			expect(first.stdout).toContain("EXIT=127");
			expect(first.stderr).toContain("still installing");
			// Reading goes on without a repeat of it; a failure names it again.
			expect((await vm.agent("true")).stderr).toBe("");
			expect((await vm.agent("exit 3")).stderr).toContain("still installing");
		} finally {
			await vm.remove();
		}
	});

	it("says to run a failed command again when the install ended meanwhile", async () => {
		const vm = await machine(running);
		try {
			const result = await vm.agent(`echo 'exit 0' > ${vm.file}; exit 1`);
			expect(result.stderr).toContain("run it again");
			expect((await vm.agent("exit 1")).stderr).toBe("");
		} finally {
			await vm.remove();
		}
	});

	it.each([
		["failed", "exit 7\n", "failed (exit 7)"],
		["was cut off", "running 999999999\n", "did not finish"],
	])("tells the agent once that the install %s", async (_how, state, text) => {
		const vm = await machine(state);
		try {
			expect((await vm.agent("true")).stderr).toContain(text);
			expect((await vm.agent("exit 1")).stderr).toBe("");
		} finally {
			await vm.remove();
		}
	});

	it("stops believing an install that never started", async () => {
		const vm = await machine("starting\n");
		try {
			const before = Date.now() / 1000 - 601;
			await utimes(vm.file, before, before);
			expect((await vm.agent("exit 1")).stderr).toBe("");
		} finally {
			await vm.remove();
		}
	});

	it("is silent on a machine without one, and to commands that are not the agent's", async () => {
		const plain = await machine(null);
		const busy = await machine(running);
		try {
			expect((await plain.agent("exit 1")).stderr).toBe("");
			expect((await busy.own("exit 1")).stderr).toBe("");
			expect((await busy.agent("true")).stderr).toContain("still installing");
		} finally {
			await plain.remove();
			await busy.remove();
		}
	});
});
