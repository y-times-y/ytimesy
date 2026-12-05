import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	ACP_TIMEOUTS,
	AcpAgentProcess,
	AcpError,
	type AcpHandlers,
	acpModelsOf,
} from "./acp-client";
import { acpHostTools } from "./acp-host-tools";
import { decidePermission } from "./acp-permissions";
import { fakeAcpBin } from "./fixtures/fake-acp";

let cwd: string;
let fake: ReturnType<typeof fakeAcpBin>;
const open: AcpAgentProcess[] = [];
beforeEach(() => {
	cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-acp-")));
});
afterEach(() => {
	for (const agent of open.splice(0)) agent.close();
	fs.rmSync(cwd, { recursive: true, force: true });
	fake?.remove();
});

function start(
	flags: string[] = [],
	overrides: Partial<AcpHandlers> = {},
	timeouts = ACP_TIMEOUTS,
) {
	fake = fakeAcpBin(flags);
	const updates: { sessionId: string; update: any }[] = [];
	const tools = acpHostTools({
		worktree: cwd,
		shell: { file: "/bin/sh", args: (c) => ["-c", c], nativePath: (v) => v },
		env: { PATH: process.env.PATH, HOME: cwd },
	});
	const agent = AcpAgentProcess.start(
		{
			command: fake.bin,
			args: ["acp"],
			cwd,
			env: { PATH: process.env.PATH, HOME: cwd },
		},
		{
			onUpdate: (sessionId, update) => updates.push({ sessionId, update }),
			permission: (request) => decidePermission(cwd, request).outcome,
			readTextFile: tools.readTextFile,
			writeTextFile: tools.writeTextFile,
			terminal: tools.terminal,
			...overrides,
		},
		timeouts,
	);
	open.push(agent);
	return { agent, updates, tools };
}

const messages = (updates: { update: any }[]) =>
	updates
		.filter((u) => u.update?.sessionUpdate === "agent_message_chunk")
		.map((u) => u.update.content.text)
		.join("");

it("initializes, opens a session with the worktree and our MCP server, and lists the agent's models", async () => {
	const { agent } = start(["--models=m1,m2,m3", "--mcp-http"]);
	const info = await agent.initialize("1.2.3");
	expect(info).toMatchObject({
		name: "fake-acp-agent",
		loadSession: false,
		resumeSession: false,
		mcp: { http: true },
	});
	const session = await agent.newSession({
		cwd,
		mcpServers: [
			{
				name: "ytimesy",
				command: "/bin/node",
				args: ["bridge.mjs"],
				env: [{ name: "K", value: "V" }],
			},
		],
	});
	expect(session).toMatchObject({
		sessionId: "fake-session-1",
		currentModel: "m1",
		modelConfigId: "model",
	});
	expect(session.models.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
	const received = fake.entries().find((e) => e.in === "initialize");
	expect(received?.message.params).toMatchObject({
		protocolVersion: 1,
		clientCapabilities: {
			fs: { readTextFile: true, writeTextFile: true },
			terminal: true,
		},
		clientInfo: { name: "ytimesy", version: "1.2.3" },
	});
	const created = fake.entries().find((e) => e.in === "session/new");
	expect(created?.message.params).toEqual({
		cwd,
		mcpServers: [
			{
				name: "ytimesy",
				command: "/bin/node",
				args: ["bridge.mjs"],
				env: [{ name: "K", value: "V" }],
			},
		],
	});
});

it("sets the chosen model through the model config option", async () => {
	const { agent } = start();
	await agent.initialize();
	const session = await agent.newSession({ cwd });
	await agent.setConfigOption(
		session.sessionId,
		session.modelConfigId as string,
		"fake-smart",
	);
	expect(
		fake.entries().find((e) => e.in === "session/set_config_option")?.message
			.params,
	).toMatchObject({ configId: "model", value: "fake-smart" });
});

it("streams a prompt's updates in order before the stop reason, with tool calls, a plan and usage", async () => {
	const { agent, updates } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	const reason = await agent.prompt(sessionId, "hello");
	expect(reason).toBe("end_turn");
	expect(messages(updates)).toBe("Hello from the fake agent.\nDone.");
	const kinds = updates.map((u) => u.update.sessionUpdate);
	expect(kinds.slice(0, 3)).toEqual([
		"agent_thought_chunk",
		"agent_message_chunk",
		"agent_message_chunk",
	]);
	expect(kinds).toContain("tool_call");
	expect(kinds).toContain("tool_call_update");
	expect(kinds).toContain("plan");
	expect(kinds).toContain("usage_update");
	// The last update arrived before the prompt returned.
	expect(kinds.at(-1)).toBe("agent_message_chunk");
});

it("serves a file write inside the worktree, and refuses one outside", async () => {
	const { agent, updates } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	await agent.prompt(sessionId, "write");
	expect(fs.readFileSync(path.join(cwd, "fake-acp.txt"), "utf8")).toBe("hi\n");
	updates.length = 0;
	await agent.prompt(sessionId, "outside-fs");
	expect(
		fake.entries().find((e) => e.out === "outside-fs-refused")?.message,
	).toContain("outside");
	const failed = updates.find(
		(u) =>
			u.update.sessionUpdate === "tool_call_update" &&
			u.update.toolCallId === "call-out",
	);
	expect(failed?.update.status).toBe("failed");
});

it("runs a terminal command inside the worktree through the safe path and returns its output", async () => {
	const { agent } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	await agent.prompt(sessionId, "run");
	const terminal = fake.entries().find((e) => e.out === "terminal");
	expect(terminal?.exit).toEqual({ exitCode: 0, signal: null });
	expect(terminal?.output.output).toContain("from-terminal");
});

it("answers a permission request: allow once inside the worktree, reject outside", async () => {
	const { agent } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	await agent.prompt(sessionId, "permission");
	await agent.prompt(sessionId, "outside");
	const answers = fake
		.entries()
		.filter((e) => e.out === "permission-answer")
		.map((e) => [path.basename(e.file), e.answer.outcome]);
	expect(answers).toEqual([
		["edited.txt", { outcome: "selected", optionId: "allow-once" }],
		["hosts", { outcome: "selected", optionId: "reject-once" }],
	]);
});

it("cancel stops a running prompt with the cancelled reason", async () => {
	const { agent, updates } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	const running = agent.prompt(sessionId, "slow");
	await new Promise((resolve) => setTimeout(resolve, 350));
	const before = updates.length;
	expect(before).toBeGreaterThan(1);
	agent.cancel(sessionId);
	expect(await running).toBe("cancelled");
	expect(fake.entries().some((e) => e.in === "session/cancel")).toBe(true);
	// It stopped well before its 30 seconds.
	expect(updates.length).toBeLessThan(40);
});

it("a cancel the agent ignores ends the process after the grace period", async () => {
	const { agent } = start(
		[],
		{},
		{
			...ACP_TIMEOUTS,
			cancelMs: 300,
		},
	);
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	const running = agent.prompt(sessionId, "hang");
	await new Promise((resolve) => setTimeout(resolve, 100));
	agent.cancel(sessionId);
	await expect(running).rejects.toMatchObject({ failure: "exited" });
});

it("an agent that exits in the middle of a turn is reported with its exit code", async () => {
	const { agent } = start();
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	const error = await agent.prompt(sessionId, "crash").catch((e) => e);
	expect(error).toBeInstanceOf(AcpError);
	expect(error).toMatchObject({ failure: "exited" });
	expect(error.message).toContain("exit 3");
	expect((await agent.exited).code).toBe(3);
});

it("a program that is not there is 'unavailable', not a hang", async () => {
	const agent = AcpAgentProcess.start(
		{ command: path.join(cwd, "nope"), args: [], cwd, env: {} },
		{
			onUpdate: () => undefined,
			permission: () => ({ outcome: "cancelled" }),
			readTextFile: async () => ({ content: "" }),
			writeTextFile: async () => ({}),
		},
	);
	open.push(agent);
	await expect(agent.initialize()).rejects.toMatchObject({
		failure: "unavailable",
	});
});

it("times out an initialize that is never answered", async () => {
	const { agent } = start(
		["--silent-initialize"],
		{},
		{
			...ACP_TIMEOUTS,
			initializeMs: 200,
		},
	);
	await expect(agent.initialize()).rejects.toMatchObject({
		failure: "timeout",
	});
});

it("times out a prompt after the agent has been quiet for the idle limit, not before", async () => {
	const { agent, updates } = start([], {}, { ...ACP_TIMEOUTS, idleMs: 400 });
	await agent.initialize();
	const { sessionId } = await agent.newSession({ cwd });
	// "slow" talks every 100 ms, so a 400 ms idle limit is never reached.
	const talking = agent.prompt(sessionId, "slow");
	await new Promise((resolve) => setTimeout(resolve, 900));
	expect(updates.length).toBeGreaterThan(5);
	agent.cancel(sessionId);
	expect(await talking).toBe("cancelled");
	const error = await agent.prompt(sessionId, "hang").catch((e) => e);
	expect(error).toMatchObject({ failure: "timeout" });
});

it("reports a sign-in the agent asks for as 'auth', and signs in only with its cached login", async () => {
	const { agent } = start(["--auth=terminal"]);
	const info = await agent.initialize();
	expect(info.authMethods).toEqual([
		{ id: "terminal-login", name: "Sign in in a terminal", type: "terminal" },
	]);
	await expect(agent.newSession({ cwd })).rejects.toMatchObject({
		failure: "auth",
	});
	// Authenticating with the method the agent does not accept fails; no token is involved.
	await expect(agent.authenticate("cached_token")).rejects.toBeInstanceOf(
		AcpError,
	);
});

it("resumes a session by id, and load replays history as updates", async () => {
	const { agent, updates } = start(["--resume", "--load"]);
	const info = await agent.initialize();
	expect(info).toMatchObject({ resumeSession: true, loadSession: true });
	await agent.newSession({ cwd });
	const resumed = await agent.resumeSession({
		sessionId: "fake-session-1",
		cwd,
		method: "session/resume",
	});
	expect(resumed.sessionId).toBe("fake-session-1");
	expect(messages(updates)).toBe("");
	await agent.resumeSession({
		sessionId: "fake-session-1",
		cwd,
		method: "session/load",
	});
	expect(messages(updates)).toBe("REPLAYED HISTORY");
	await expect(
		agent.resumeSession({ sessionId: "gone", cwd, method: "session/resume" }),
	).rejects.toBeInstanceOf(AcpError);
});

it("reads model choices from grouped, flat and missing config options", () => {
	expect(acpModelsOf(undefined)).toEqual({
		models: [],
		current: null,
		configId: null,
	});
	expect(
		acpModelsOf([
			{ id: "mode", category: "mode", type: "select", options: [] },
			{
				id: "m",
				category: "model",
				type: "select",
				currentValue: "b",
				options: [
					{ group: "g", name: "G", options: [{ value: "a", name: "A" }] },
					{ value: "b", name: "B" },
				],
			},
		]),
	).toEqual({
		models: [
			{ id: "a", label: "A" },
			{ id: "b", label: "B" },
		],
		current: "b",
		configId: "m",
	});
});
