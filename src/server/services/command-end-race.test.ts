import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { agentOutputDirectory } from "./agent-output-artifacts";
import { commandRoot, completedAgentCommands } from "./api-agent-command-tools";
import { observeBackgroundCommands } from "./background-command-observation";
import type { WorkspaceMachines } from "./workspace-machines";

const run = promisify(execFile);
const cleanup: string[] = [];
afterEach(async () => {
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/**
 * A command that ends between two looks: asked whether its session is there,
 * `tmux` first writes the status (the command's last act), then says no.
 * Seen on a Mac runner, 2026-12-26: "42 passed" under a card "Interrupted".
 */
async function endsWhileLookedAt(status = "0") {
	const sessionId = crypto.randomUUID();
	const id = crypto.randomUUID();
	const root = commandRoot(sessionId);
	const outputs = agentOutputDirectory(sessionId);
	const bin = await mkdtemp("/tmp/yt-tmux-");
	cleanup.push(root, outputs, bin);
	await mkdir(root, { recursive: true });
	await mkdir(outputs, { recursive: true });
	await writeFile(
		`${root}/${id}.background`,
		JSON.stringify({ label: "Test suite", startedAt: 1_000 }),
	);
	await writeFile(`${outputs}/${id}.stdout`, "42 passed\n");
	await writeFile(
		join(bin, "tmux"),
		`#!/bin/sh\nprintf '%s\\n' ${status} > '${root}/${id}.status'\nexit 1\n`,
	);
	await chmod(join(bin, "tmux"), 0o755);
	const machines = {
		exec: async (_vm: unknown, command: string) => {
			const { stdout, stderr } = await run("bash", ["-c", command], {
				env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
			});
			return { exitCode: 0, stdout, stderr };
		},
	} as unknown as WorkspaceMachines;
	return { machines, vm: WorkspaceId("vm"), sessionId, id };
}

it("a background command that ends while it is looked at has its own exit status", async () => {
	const { machines, vm, sessionId, id } = await endsWhileLookedAt();
	const exits = await observeBackgroundCommands({
		machines,
		vm,
		cwd: "/tmp",
		sessionId,
		ids: [id],
		claim: true,
	});
	expect(exits).toMatchObject([{ id, exitCode: 0, lastLines: "42 passed\n" }]);
});

it("a command the agent waits for that ends while it is looked at has its own exit status", async () => {
	const { machines, vm, sessionId, id } = await endsWhileLookedAt("3");
	expect(
		await completedAgentCommands({
			machines,
			vm,
			cwd: "/tmp",
			sessionId,
			ids: [id],
			signal: new AbortController().signal,
		}),
	).toEqual([{ id, status: 3, stopped: null }]);
});
