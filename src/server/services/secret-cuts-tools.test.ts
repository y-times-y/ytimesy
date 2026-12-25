import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import {
	agentSecretsEnvFile,
	REDACTED,
	REDACTED_NAMES_VARIABLE,
} from "#/domain/project-secret";
import {
	agentOutputArtifacts,
	agentOutputDirectory,
} from "./agent-output-artifacts";
import { apiAgentCommandTools } from "./api-agent-command-tools";
import { apiAgentFileTools } from "./api-agent-file-tools";
import { commandScopeRoot } from "./api-command-scope";
import { observeBackgroundCommandStates } from "./background-command-observation";
import { leanShapeTools } from "./lean-tools";
import { withRedactedResults } from "./redacted-tools";
import type { WorkspaceMachines } from "./workspace-machines";

// The real tools and scripts, with this machine as the VM. Made-up values:
// SECOND starts with FIRST, and no three characters of it occur in an id.
const FIRST = "QZWXJKVB-LMNR";
const SECOND = `${FIRST}-UYPD`;
const cleanups: string[] = [];
afterEach(() => {
	for (const path of cleanups.splice(0))
		rmSync(path, { recursive: true, force: true });
});

/** A part of either value: three characters in a row, outside the placeholder. */
function partShown(value: unknown) {
	const shown = JSON.stringify(value).replaceAll(REDACTED, "\u0001");
	for (let at = 0; at + 3 <= SECOND.length; at++)
		if (shown.includes(SECOND.slice(at, at + 3)))
			return SECOND.slice(at, at + 3);
	return null;
}

/**
 * `vm`: the VM has the values in its env file and the turn does not know them
 * (what a box and a notice see). `turn`: only the turn knows them.
 * `variables`: a local chat, whose commands get them as variables.
 */
async function fixture(knows: "vm" | "turn" | "variables") {
	const root = mkdtempSync(join(tmpdir(), "secret-cuts-"));
	const envPath = join(root, "agent.env");
	writeFileSync(
		envPath,
		agentSecretsEnvFile(
			knows === "vm"
				? [
						{ name: "FIRST", value: FIRST, kind: "runtime" },
						{ name: "SECOND", value: SECOND, kind: "runtime" },
					]
				: [],
		),
	);
	// Prints made-up output without the values in the command itself.
	writeFileSync(
		join(root, "print.py"),
		`import sys, time
S = '${SECOND}'; F = S[:${FIRST.length}]
exec(sys.argv[1])`,
	);
	// Where ripgrep is not installed (CI): the one line of the file it is given.
	mkdirSync(join(root, "bin"));
	writeFileSync(
		join(root, "bin/rg"),
		'#!/bin/bash\nfor last; do :; done; printf 1:; cat "$last"\n',
		{ mode: 0o755 },
	);
	const variables: Record<string, string> =
		knows === "variables"
			? {
					FIRST,
					SECOND,
					[REDACTED_NAMES_VARIABLE]: "FIRST SECOND",
				}
			: {};
	const sessionId = randomUUID();
	const turnId = randomUUID();
	cleanups.push(
		root,
		commandScopeRoot(turnId),
		commandScopeRoot(`bg-${sessionId}`),
		`/tmp/ytimesy-api-commands/${sessionId}`,
		agentOutputDirectory(sessionId),
	);
	const machines = {
		exec: (_vm: string, command: string) =>
			new Promise((done) =>
				execFile(
					"bash",
					["-c", command],
					{
						cwd: root,
						env: {
							...process.env,
							PATH: `${process.env.PATH}:${join(root, "bin")}`,
							...variables,
							YTIMESY_AGENT_SECRETS_ENV: envPath,
						},
						maxBuffer: 64 * 1024 * 1024,
					},
					(error, stdout, stderr) =>
						done({
							exitCode: error ? Number(error.code) || 1 : 0,
							stdout,
							stderr,
						}),
				),
			),
		writeTextFile: async (_vm: string, path: string, contents: string) =>
			writeFileSync(path, contents),
	} as unknown as WorkspaceMachines;
	const workspace = { machines, vm: WorkspaceId("local"), cwd: root };
	const signal = new AbortController().signal;
	const output = agentOutputArtifacts({ ...workspace, sessionId, signal });
	const commands = apiAgentCommandTools({
		...workspace,
		sessionId,
		turnId,
		readOnly: false,
		signal,
		output,
		once: async (_id, run) => run(),
	});
	const secrets = knows === "turn" ? [FIRST, SECOND] : [];
	const tools = withRedactedResults(
		{
			...commands,
			read_output: output.readTool,
			...leanShapeTools("claude", commands, {
				workspace: async () => workspace,
				sessionId,
				turnId,
				signal,
				once: (_id, _fingerprint, run) => run(),
				installHelpers: async () => {},
			}).tools,
		},
		secrets,
	);
	const call = async <T = Record<string, unknown>>(
		name: string,
		args: object,
	) =>
		(await (
			tools[name] as {
				execute: (input: object, options: object) => Promise<unknown>;
			}
		).execute(args, { toolCallId: randomUUID(), messages: [] })) as T;
	const python = (program: string) =>
		`python3 -u ${join(root, "print.py")} '${program.replaceAll("'", "'\\''")}'`;
	const outputs = agentOutputDirectory(sessionId);
	return {
		root,
		outputs,
		workspace,
		sessionId,
		signal,
		call,
		python,
		variables,
	};
}

type Page = { id: string; stdout: string; nextStart: number | null };

for (const knows of ["vm", "turn", "variables"] as const)
	describe(`a cut through a secret known to the ${knows}`, () => {
		it("shows no part of it at either edge of any page, one or two in a row", async () => {
			const { call, python } = await fixture(knows);
			const lead = 40;
			const print = (value: string) =>
				python(
					`sys.stdout.write("a" * ${32_000 + lead} + ${value} + "z" * 40000)`,
				);
			for (const value of ["S", "F + S"]) {
				const length = value === "S" ? SECOND.length : FIRST.length * 2 + 5;
				const { id } = await call<Page>("execute_command", {
					command: print(value),
					yieldSeconds: 20,
				});
				const starts = [
					// The page's end runs through it, then its start does.
					...Array.from({ length: length + 2 }, (_, at) => lead - 1 + at),
					...Array.from(
						{ length: length + 2 },
						(_, at) => 32_000 + lead - 1 + at,
					),
				];
				await Promise.all(
					starts.map(async (start) => {
						const page = await call<Page>("read_command", { id, start });
						expect({ value, start, part: partShown(page) }).toEqual({
							value,
							start,
							part: null,
						});
						expect(page.nextStart).toBe(start + 32_000);
						const same = await call<{ content: string }>("read_output", {
							reference: id,
							start,
						});
						expect({ start, part: partShown(same.content) }).toEqual({
							start,
							part: null,
						});
					}),
				);
			}
		}, 90_000);

		it("shows no part of it where long output keeps its end", async () => {
			const { call, python } = await fixture(knows);
			for (let at = 0; at <= SECOND.length + 1; at += 3) {
				const shown = await call<unknown>("Bash", {
					command: python(
						`sys.stdout.write("a" * 60000 + S + "z" * (${50 * 1024 - at}))`,
					),
				});
				expect({ at, part: partShown(shown) }).toEqual({ at, part: null });
				expect(JSON.stringify(shown)).toContain("zzz");
			}
		}, 90_000);

		it("holds a value back that a running command has written half of", async () => {
			const { call, python } = await fixture(knows);
			let page = await call<Page>("execute_command", {
				command: python(
					`sys.stdout.write("one " + S[:7]); time.sleep(3); sys.stdout.write(S[7:] + " two"); time.sleep(2); print(" three")`,
				),
				yieldSeconds: 1,
			});
			const shown = [page.stdout];
			const { id } = page;
			while (page.nextStart !== null) {
				page = await call<Page>("continue_command", {
					id,
					start: page.nextStart,
					seconds: 1,
				});
				shown.push(page.stdout);
			}
			expect(shown[0]).toBe("one ");
			for (const piece of shown) expect(partShown(piece)).toBeNull();
			expect(shown.join("")).toBe(`one ${REDACTED} two three\n`);
		}, 30_000);

		it("shows no part of one that a killed command had begun, nor does its file", async () => {
			const { call, python, outputs } = await fixture(knows);
			const page = await call<Page & { status: number }>("execute_command", {
				command: `${python(`sys.stdout.write("one " + S[:9])`)}; exit 137`,
				yieldSeconds: 20,
			});
			expect(page).toMatchObject({ status: 137, stdout: "one " });
			const file = await call<unknown>("Read", {
				file_path: `${outputs}/${page.id}.stdout`,
			});
			expect(JSON.stringify(file)).toContain("one ");
			expect(partShown(file)).toBeNull();
			const shown = await call<unknown>("Bash", {
				command: `${python(`sys.stdout.write("one " + S[:9])`)}; exit 137`,
			});
			expect(partShown(shown)).toBeNull();
		}, 60_000);

		it("shows no part of it in a long line", async () => {
			const { root, call } = await fixture(knows);
			for (let at = 0; at <= SECOND.length; at++) {
				writeFileSync(
					join(root, "long.txt"),
					`first\n${"a".repeat(2_000 - at)}${SECOND} rest\nlast\n`,
				);
				const shown = await call<unknown>("Read", {
					file_path: join(root, "long.txt"),
				});
				expect({ at, part: partShown(shown) }).toEqual({ at, part: null });
				expect(JSON.stringify(shown)).toContain("last");
			}
		}, 60_000);
	});

describe("a search with a long answer", () => {
	it("shows no part of a value where the answer ends", async () => {
		const { root, call } = await fixture("turn");
		for (let at = 0; at <= SECOND.length; at += 4) {
			const name = `found${at}`;
			writeFileSync(
				join(root, "one-line.txt"),
				`${name}${"a".repeat(50 * 1024 - name.length - at - 2)}${SECOND}${"z".repeat(500)}\n`,
			);
			const shown = await call<string>("Grep", {
				pattern: name,
				path: join(root, "one-line.txt"),
				output_mode: "content",
			});
			expect(shown).toContain("aaaa");
			expect({ at, part: partShown(shown) }).toEqual({ at, part: null });
		}
	}, 30_000);
});

describe("what the chat's agent is told of a background command", () => {
	it.each(["vm", "variables"] as const)(
		"has no value and no part of one in its last lines (%s)",
		async (knows) => {
			const { call, python, workspace, sessionId, variables } =
				await fixture(knows);
			const started = await call<{ id?: string }>("execute_command", {
				command: python(
					`time.sleep(1.5); sys.stdout.write("a" * 5000 + S + "z" * 3990 + "\\n" + "done " + S)`,
				),
				yieldSeconds: 0,
				background: { label: "print" },
			});
			// The turn ends first, and with it what only its commands had.
			for (const name of Object.keys(variables)) delete variables[name];
			let exits: { lastLines: string }[] = [];
			for (let tries = 0; !exits.length && tries < 60; tries++) {
				await new Promise((done) => setTimeout(done, 250));
				exits = (
					await observeBackgroundCommandStates({
						...workspace,
						sessionId,
						ids: [started.id as string],
						claim: true,
					})
				).exits;
			}
			expect(exits[0]?.lastLines).toContain(`done ${REDACTED}`);
			expect(partShown(exits[0]?.lastLines)).toBeNull();
		},
		30_000,
	);
});

describe("text that is written back", () => {
	it("a patch keeps the value a file has", async () => {
		const { root, workspace, signal } = await fixture("vm");
		await workspace.machines.exec(workspace.vm, "git init -q .");
		writeFileSync(join(root, "app.conf"), `key=${SECOND}\nmode=old\n`);
		const tools = withRedactedResults(
			apiAgentFileTools({
				...workspace,
				readOnly: false,
				signal,
				once: async (_id: string, run: () => Promise<unknown>) => run(),
			} as never),
			[SECOND],
		);
		await (
			tools.apply_patch as {
				execute: (input: object, options: object) => Promise<unknown>;
			}
		).execute(
			{
				patch:
					"*** Begin Patch\n*** Update File: app.conf\n@@\n-mode=old\n+mode=new\n*** End Patch",
			},
			{ toolCallId: "patch", messages: [] },
		);
		expect(readFileSync(join(root, "app.conf"), "utf8")).toBe(
			`key=${SECOND}\nmode=new\n`,
		);
	}, 30_000);
});
