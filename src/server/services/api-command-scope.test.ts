import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { HEAVY_SLOTS_DIRECTORY, OPEN_HEAVY_SLOTS } from "#/domain/heavy-jobs";
import { WorkspaceId } from "#/domain/ids";
import { SOURCE_AGENT_SECRETS } from "#/domain/project-secret";
import { scopedShellCommand, stopApiTurnCommands } from "./api-command-scope";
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

/** The argv a POSIX shell makes of `command`. */
function argvOf(command: string) {
	return execFileSync(
		"sh",
		["-c", `for word in ${command}; do printf '%s\\0' "$word"; done`],
		{ encoding: "utf8" },
	)
		.split("\0")
		.slice(0, -1);
}

/** Runs `command` on a machine with `freeBytes` of disk, whose count of memory kills rises when `killed`. */
async function runOnTightMachine(input: {
	command: string;
	freeBytes: number;
	killed: boolean;
}) {
	const turnId = crypto.randomUUID();
	const tightMachine = `import os, pathlib
real, looks = pathlib.Path.read_text, [0]
def read_text(self, *args, **options):
    if str(self) not in ('/sys/fs/cgroup/memory.events', '/proc/vmstat'): return real(self, *args, **options)
    looks[0] += ${input.killed ? 1 : 0}
    return 'pgfault 9\\noom_kill ' + str(looks[0]) + '\\n'
pathlib.Path.read_text = read_text
os.statvfs = lambda path: type('Disk', (), {'f_bavail': ${input.freeBytes}, 'f_frsize': 1})
`;
	const [python, flag, script, ...args] = argvOf(
		scopedShellCommand({
			turnId,
			cwd: "/tmp",
			command: input.command,
			seconds: 10,
		}),
	);
	try {
		return await run(python, [flag, `${tightMachine}${script}`, ...args]).then(
			({ stderr }) => ({ code: 0, stderr }),
			(error: { code: number; stderr: string }) => error,
		);
	} finally {
		await rm(`/tmp/ytimesy-api-command-scopes/${turnId}`, {
			recursive: true,
			force: true,
		});
	}
}

describe.runIf(process.platform === "linux")(
	"why a command failed on a tight machine",
	() => {
		const roomy = 50 * 1024 ** 3;

		it("says that memory ran out, and not to add swap", async () => {
			const failed = await runOnTightMachine({
				command: "exit 137",
				freeBytes: roomy,
				killed: true,
			});
			expect(failed.code).toBe(137);
			expect(failed.stderr).toMatch(
				/ran out of memory.*Do not add a swap file/,
			);
		});

		it("says how little disk is left", async () => {
			const failed = await runOnTightMachine({
				command: "exit 1",
				freeBytes: 40 * 1024 ** 2,
				killed: false,
			});
			expect(failed.stderr).toContain("only 40 MB of disk left");
		});

		it("adds nothing to a command that worked, or that failed for its own reason", async () => {
			const worked = await runOnTightMachine({
				command: "true",
				freeBytes: 0,
				killed: true,
			});
			const failed = await runOnTightMachine({
				command: "exit 3",
				freeBytes: roomy,
				killed: false,
			});
			expect(worked).toMatchObject({ code: 0, stderr: "" });
			expect(failed).toMatchObject({ code: 3, stderr: "" });
		});
	},
);
