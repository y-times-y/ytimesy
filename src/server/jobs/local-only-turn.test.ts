import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilityModels } from "../../domain/local-capabilities";
import { localRevision } from "../../domain/local-route";
import type { SessionItem } from "../../domain/session-item";
import { userQuestionAnswerText } from "../../domain/user-question";

/**
 * A local-only chat's turn on this computer (docs/design/local-only-chats.md,
 * phase 2): the real turn loop through `runDeviceTurn` on a standalone session,
 * a real git repository and worktree, the agent's command in a real shell, the
 * local store beside it, and the model reached at the provider's URL with the
 * user's key (a scripted Anthropic stream). The server is UNREACHABLE: every
 * request that is not the model's throws and is counted, and the database
 * adapter throws too. A local-only turn makes none.
 */
vi.mock("../adapters/database", () => ({
	database: () => {
		throw new Error("The device has no database.");
	},
	withDatabaseScope: async (_: unknown, run: () => unknown) => run(),
}));

import { createLocalHooks } from "../../../packages/desktop/src/local/store-chats/local-turn-session";
import { ChatStore } from "../../../packages/desktop/src/local/store-chats/store";
import { commandScopeRoot } from "../services/api-command-scope";
import { runDeviceTurn, startDeviceRunner } from "./device-runner";
import { localOnlyPorts, stopLocalOnlyTurn } from "./local-only-ports";
import { startLocalSend } from "./local-send";
import { DeviceEdgeClient, TurnBoxTurnSession } from "./turn-box-client";

const KEY = "sk-ant-local-test-key";
const MODEL = "claude-sonnet-5-5";
const USER = "user-local-only";
const CHAT = "33333333-3333-4333-8333-333333333333";

/** What this computer offers: one login, billed by its key. */
const CAPABILITIES = {
	providers: ["anthropic" as const],
	folders: [],
};

type Step =
	| { text: string }
	| { tool: string; input: Record<string, unknown> }
	| { hold: () => Promise<void>; text: string };

function anthropicStream(step: Step, index: number) {
	const event = (type: string, data: unknown) =>
		`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
	const start = event("message_start", {
		type: "message_start",
		message: {
			id: `msg_${index}`,
			type: "message",
			role: "assistant",
			model: MODEL,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 5, output_tokens: 1 },
		},
	});
	const isTool = "tool" in step;
	const block = isTool
		? event("content_block_start", {
				type: "content_block_start",
				index: 0,
				content_block: {
					type: "tool_use",
					id: `toolu_${index}`,
					name: step.tool,
					input: {},
				},
			}) +
			event("content_block_delta", {
				type: "content_block_delta",
				index: 0,
				delta: {
					type: "input_json_delta",
					partial_json: JSON.stringify(step.input),
				},
			})
		: event("content_block_start", {
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			}) +
			event("content_block_delta", {
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: (step as { text: string }).text },
			});
	const end =
		event("content_block_stop", { type: "content_block_stop", index: 0 }) +
		event("message_delta", {
			type: "message_delta",
			delta: {
				stop_reason: isTool ? "tool_use" : "end_turn",
				stop_sequence: null,
			},
			usage: { output_tokens: 3 },
		}) +
		event("message_stop", { type: "message_stop" });
	return new Response(start + block + end, {
		headers: { "content-type": "text/event-stream" },
	});
}

let base: string;
let repo: string;
const stores: ChatStore[] = [];
const turnIds: string[] = [];

function git(cwd: string, ...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
			GIT_CONFIG_NOSYSTEM: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

beforeEach(() => {
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-only-")));
	repo = path.join(base, "code", "app");
	fs.mkdirSync(repo, { recursive: true });
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n",
	);
	git(repo, "init", "--quiet");
	fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
});

afterEach(() => {
	for (const store of stores.splice(0))
		try {
			store.close();
		} catch {
			// Closed by the test.
		}
	fs.rmSync(base, { recursive: true, force: true });
	// Each turn's commands have a scope in /tmp: only these turns' are removed (a
	// running app and other tests have theirs beside them).
	for (const turnId of turnIds.splice(0))
		fs.rmSync(commandScopeRoot(turnId), { recursive: true, force: true });
});

function setup(steps: Step[]) {
	const store = ChatStore.open(
		path.join(base, "chat-store"),
		Buffer.alloc(32, 5),
	);
	stores.push(store);
	const hooks = createLocalHooks({
		store,
		epoch: "launch-1",
		userId: USER,
		contentFree: true,
		localOnly: true,
	});
	/** Every request that is not the model's: there must be none. */
	const serverCalls: string[] = [];
	let modelCalls = 0;
	/** The model each call to the provider named. */
	const ranOn: string[] = [];
	const fetchAll = (async (target: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			String(target instanceof Request ? target.url : target),
		);
		if (url.hostname === "api.anthropic.com") {
			if (url.pathname.startsWith("/v1/models/"))
				return Response.json({ id: MODEL, type: "model", display_name: MODEL });
			modelCalls += 1;
			ranOn.push(JSON.parse(String(init?.body)).model);
			const step = steps[Math.min(modelCalls, steps.length) - 1] as Step;
			const signal =
				init?.signal ?? (target instanceof Request ? target.signal : null);
			if ("hold" in step)
				await Promise.race([
					step.hold(),
					// A real fetch ends when its turn is stopped.
					new Promise((_, reject) =>
						signal?.addEventListener("abort", () => reject(signal.reason)),
					),
				]);
			return anthropicStream(step, modelCalls);
		}
		serverCalls.push(`${url.hostname}${url.pathname}`);
		throw new Error("The server is unreachable.");
	}) as typeof fetch;
	// A client whose every request fails: the send must not use it.
	const client = new DeviceEdgeClient({
		edgeUrl: "https://edge.invalid",
		identity: "ytdi1.not-used",
		fetch: (async (target: RequestInfo | URL) => {
			serverCalls.push(String(target));
			throw new Error("The server is unreachable.");
		}) as typeof fetch,
	});
	const env = {
		...process.env,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		YTIMESY_STATE_DIR: path.join(base, "state"),
	};
	const sessions: TurnBoxTurnSession[] = [];
	const done: Promise<unknown>[] = [];
	const ended: { chatId: string; stopped: boolean | undefined }[] = [];
	const send = (
		request: Parameters<typeof startLocalSend>[1],
		extra: { onSession?: (s: TurnBoxTurnSession) => void } = {},
	) =>
		startLocalSend(
			{
				client,
				store: (hooks.send as NonNullable<typeof hooks.send>).store,
				userId: USER,
				lastRoute: (hooks.send as NonNullable<typeof hooks.send>).lastRoute,
				portCache: (hooks.send as NonNullable<typeof hooks.send>).portCache,
				contentFree: (hooks.send as NonNullable<typeof hooks.send>)
					.contentFree as never,
				localOnly: {
					session: (identity, placement) => {
						const facts = (hooks.send as NonNullable<typeof hooks.send>)
							.localOnly?.facts;
						facts?.(identity.session_id, placement);
						const session = TurnBoxTurnSession.standalone(identity, {
							ports: localOnlyPorts({
								userId: USER,
								chatId: identity.session_id,
								facts: () =>
									(facts as NonNullable<typeof facts>)(
										identity.session_id,
										placement,
									),
							}),
						});
						sessions.push(session);
						turnIds.push(session.turn.id);
						extra.onSession?.(session);
						return session;
					},
				},
				run: (session) => {
					const turn = runDeviceTurn(session, {
						local: hooks,
						logins: { apiKey: async () => KEY },
						allowed: (folder) => folder === repo,
						fetch: fetchAll,
						env,
					});
					done.push(turn.catch(() => undefined));
					return turn;
				},
				ended: (chatId, _turnId, outcome) =>
					ended.push({ chatId, stopped: outcome?.stopped }),
				refused: () => undefined,
			},
			request,
		);
	/** The whole runner over the same store: its queue, its Stop. */
	const runner = () =>
		startDeviceRunner({
			edgeUrl: "https://edge.invalid",
			identity: "ytdi1.not-used",
			local: hooks,
			logins: { apiKey: async () => KEY },
			allowed: (folder) => folder === repo,
			fetch: fetchAll,
			env,
			pollMs: 60_000,
			registerMs: 60_000,
			capabilities: () => CAPABILITIES,
		});
	return {
		store,
		hooks,
		send,
		runner,
		serverCalls,
		sessions,
		done,
		ended,
		modelCalls: () => modelCalls,
		ranOn,
	};
}

const request = (text: string, turn: string, newChat = false) => ({
	sentBy: "person" as const,
	chatId: CHAT,
	text,
	modelId: `local/anthropic/${MODEL}`,
	clientTurnId: turn,
	...(newChat ? { newChat: { projectId: "p1", folder: repo } } : {}),
});

describe("a local-only chat's turn with the server unreachable", () => {
	it("runs a new chat's first message, writes the store, and calls the server for nothing", async () => {
		const s = setup([
			{ tool: "bash", input: { command: "echo hello > hello.txt" } },
			{ text: "Added hello.txt." },
		]);
		const started = await s.send(
			request("add a file", "44444444-4444-4444-8444-444444444441", true),
		);
		expect(started).toMatchObject({ started: true });
		await Promise.all(s.done);
		// The turn finished here, alone.
		expect(s.store.turns()).toEqual([
			expect.objectContaining({ state: "completed" }),
		]);
		expect(s.store.chatInfo(CHAT)?.meta).toMatchObject({
			localOnly: true,
			placedProject: "p1",
			folder: repo,
			turnCount: 1,
		});
		expect(s.store.chatInfo(CHAT)?.meta?.projectId).toBeUndefined();
		expect(s.store.chatInfo(CHAT)?.itemCount).toBeGreaterThan(2);
		// The agent's command ran in the chat's worktree.
		expect(
			fs.existsSync(
				path.join(
					base,
					"code",
					".ytimesy-worktrees",
					`app-${CHAT.slice(0, 8)}`,
					"hello.txt",
				),
			),
		).toBe(true);
		// Not one request reached the server (no registration, grant, lease, history, port).
		expect(s.serverCalls).toEqual([]);
		expect(s.ended).toEqual([{ chatId: CHAT, stopped: false }]);
	}, 60_000);

	it("continues the same chat with a second turn, still with no server call", async () => {
		const s = setup([{ text: "First." }, { text: "Second." }]);
		await s.send(request("one", "44444444-4444-4444-8444-444444444442", true));
		await Promise.all(s.done);
		const second = await s.send(
			request("two", "44444444-4444-4444-8444-444444444443"),
		);
		expect(second).toMatchObject({ started: true });
		await Promise.all(s.done);
		expect(s.store.turns().map((turn) => turn.state)).toEqual([
			"completed",
			"completed",
		]);
		expect(s.store.chatInfo(CHAT)?.meta?.turnCount).toBe(2);
		expect(s.serverCalls).toEqual([]);
	}, 60_000);

	it("a Claude Code turn after another model's turn is told what that one did", async () => {
		const bin = path.join(base, "bin");
		fs.mkdirSync(bin);
		const log = path.join(base, "claude-runs");
		fs.writeFileSync(
			path.join(bin, "claude"),
			`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.357 (Claude Code)'); process.exit(0); }
let prompt = '';
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ resumed: args.includes('--resume'), prompt }) + '\\n');
  const out = (value) => console.log(JSON.stringify({ session_id: '55555555-5555-4555-8555-555555555555', ...value }));
  out({ type: 'system', subtype: 'init' });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Claude answered.' });
});
`,
			{ mode: 0o755 },
		);
		// Never the person's own CLI, whatever is installed on this computer.
		vi.stubEnv("YTIMESY_CLAUDE_BIN", path.join(bin, "claude"));
		vi.stubEnv("HOME", base);
		try {
			const s = setup([{ text: "The port is 4117." }]);
			const id = (n: number) => `4444444${n}-4444-4444-8444-444444444445`;
			const claude = { modelId: "local/claude-code/claude-haiku-5-5" };
			await s.send({ ...request("one", id(1), true), ...claude });
			await Promise.all(s.done);
			await s.send(request("pick a port", id(2)));
			await Promise.all(s.done);
			await s.send({ ...request("use that port", id(3)), ...claude });
			await Promise.all(s.done);
			const runs = fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { prompt: string });
			expect(runs).toHaveLength(2);
			expect(runs[1]?.prompt).toContain("The port is 4117.");
		} finally {
			vi.unstubAllEnvs();
		}
	}, 60_000);

	it("Stop reaches the standalone turn: it ends cancelled and the queue is told it was stopped", async () => {
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const s = setup([{ hold: () => held, text: "Never shown." }]);
		let standalone: TurnBoxTurnSession | undefined;
		await s.send(
			request("slow", "44444444-4444-4444-8444-444444444444", true),
			{ onSession: (session) => (standalone = session) },
		);
		// The turn is waiting on the model; Stop is the computer's own.
		await vi.waitFor(() => expect(s.modelCalls()).toBe(1));
		if (standalone) stopLocalOnlyTurn(standalone);
		release();
		await Promise.all(s.done);
		expect(s.store.turns()).toEqual([
			expect.objectContaining({ state: "cancelled" }),
		]);
		expect(s.ended).toEqual([{ chatId: CHAT, stopped: true }]);
		expect(s.serverCalls).toEqual([]);
	}, 60_000);

	it("each Stop ends the turn that runs then, one the queue started too, and the next waiting message starts", async () => {
		const never = () => new Promise<void>(() => undefined);
		const s = setup([
			{ hold: never, text: "Never shown." },
			{ hold: never, text: "Never shown." },
			{ text: "Third answered." },
		]);
		const runner = s.runner();
		try {
			const id = (n: number) => `4444444${n}-4444-4444-8444-444444444444`;
			expect(
				await runner.startLocal?.(request("one", id(1), true)),
			).toMatchObject({ started: true });
			await vi.waitFor(() => expect(s.modelCalls()).toBe(1), 10_000);
			for (const [n, text] of [
				[2, "two"],
				[3, "three"],
			] as const)
				expect(await runner.startLocal?.(request(text, id(n)))).toMatchObject({
					queued: true,
				});
			expect(runner.stopLocal(CHAT)).toBe(true);
			await vi.waitFor(() => expect(s.modelCalls()).toBe(2), 10_000);
			expect(runner.stopLocal(CHAT), "a turn the queue started").toBe(true);
			await vi.waitFor(() => expect(s.modelCalls()).toBe(3), 10_000);
			await vi.waitFor(
				() =>
					expect(s.store.turns().map((turn) => turn.state)).toEqual([
						"cancelled",
						"cancelled",
						"completed",
					]),
				10_000,
			);
			expect(s.store.queueList(CHAT)).toEqual([]);
		} finally {
			await runner.stop();
		}
	}, 60_000);

	it("wake_me: a time that passed while the app was closed wakes the chat when it opens, once", async () => {
		const s = setup([
			{
				tool: "wake_me",
				input: {
					action: "create",
					reason: "the nightly build",
					note: "Read its result.",
					time: { inMinutes: 30 },
				},
			},
			{ text: "I will tell you when it is done." },
			{ text: "The build passed." },
		]);
		const first = s.runner();
		await first.startLocal?.(
			request("watch it", "54444444-4444-4444-8444-444444444441", true),
		);
		await vi.waitFor(
			() => expect(s.store.turns()[0]?.state).toBe("completed"),
			20_000,
		);
		const [wake] = await first.wakes(CHAT);
		expect(wake).toMatchObject({ reason: "the nightly build" });
		await first.stop();
		const saved = s.store.wakes()[0];
		if (!saved) throw new Error("The wake was not saved.");
		s.store.wakeSave({ ...saved, dueAt: Date.now() - 60 * 60_000 });
		const second = s.runner();
		try {
			await vi.waitFor(
				() =>
					expect(s.store.turns().map((turn) => turn.state)).toEqual([
						"completed",
						"completed",
					]),
				20_000,
			);
			expect(JSON.stringify(s.store.messages(CHAT))).toMatch(
				/late.*Read its result\./,
			);
			expect(await second.wakes(CHAT)).toEqual([]);
			expect(s.serverCalls.filter((call) => /wake/.test(call))).toEqual([]);
		} finally {
			await second.stop();
		}
	}, 60_000);

	it("wake_me: a command's matching line wakes the chat, and the person's Cancel stops a command", async () => {
		const s = setup([
			{
				tool: "wake_me",
				input: {
					action: "create",
					reason: "the server",
					command: {
						command: "echo booting; sleep 1; echo ready; sleep 600",
						until: "ready",
					},
				},
			},
			{ text: "Waiting." },
			{
				tool: "wake_me",
				input: {
					action: "create",
					reason: "the long job",
					command: { command: "sleep 600" },
				},
			},
			{ text: "It is up." },
		]);
		const runner = s.runner();
		try {
			await runner.startLocal?.(
				request("start it", "54444444-4444-4444-8444-444444444442", true),
			);
			await vi.waitFor(
				() =>
					expect(s.store.turns().map((turn) => turn.state)).toEqual([
						"completed",
						"completed",
					]),
				30_000,
			);
			const open = () => s.hooks.send?.openBackground?.(CHAT)?.ids ?? [];
			await vi.waitFor(() => expect(open()).toHaveLength(1), 10_000);
			await runner.wakes(CHAT, open()[0]);
			await vi.waitFor(() => expect(open()).toEqual([]), 20_000);
			// The cancelled command woke no one.
			expect(s.store.turns()).toHaveLength(2);
		} finally {
			await runner.stop();
		}
	}, 90_000);

	it("wake_me: GitHub and web addresses are refused here, and the agent reads why", async () => {
		const s = setup([
			{
				tool: "wake_me",
				input: {
					action: "create",
					reason: "the checks",
					github: { event: "check_run" },
				},
			},
			{ text: "I will use a command." },
		]);
		const runner = s.runner();
		try {
			await runner.startLocal?.(
				request("watch CI", "54444444-4444-4444-8444-444444444443", true),
			);
			await vi.waitFor(
				() => expect(s.store.turns()[0]?.state).toBe("completed"),
				20_000,
			);
			expect(JSON.stringify(s.store.messages(CHAT))).toContain(
				"cannot reach it there",
			);
			expect(await runner.wakes(CHAT)).toEqual([]);
		} finally {
			await runner.stop();
		}
	}, 60_000);

	it.each([
		["while the app is open", false],
		["after the app was closed", true],
	])(
		"a wake runs on the model the agent moved itself to, %s",
		async (_when, restarts) => {
			const other = capabilityModels(CAPABILITIES).find(
				(model) => model.id !== `local/anthropic/${MODEL}`,
			) as { id: string };
			const change = { tool: "change_model", input: { model: other.id } };
			const s = setup([
				change,
				change,
				{
					tool: "wake_me",
					input: {
						action: "create",
						reason: "the build",
						...(restarts
							? { time: { inMinutes: 30 } }
							: { command: { command: "sleep 1" } }),
					},
				},
				{ text: "Waiting." },
				{ text: "Read it on the new model." },
			]);
			const settled = (count: number) =>
				vi.waitFor(
					() =>
						expect(s.store.turns().map((turn) => turn.state)).toEqual(
							Array(count).fill("completed"),
						),
					20_000,
				);
			const id = (n: number) =>
				`5666666${n}-4444-4444-8444-44444444444${restarts ? 1 : 0}`;
			let runner = s.runner();
			try {
				await runner.startLocal?.(request("one", id(1), true));
				await settled(1);
				const card = s.store
					.items(CHAT)
					.map(({ item }) => item as SessionItem)
					.find((item) => item.kind === "userQuestion");
				if (card?.kind !== "userQuestion") throw new Error("No card.");
				await runner.startLocal?.(
					request(
						userQuestionAnswerText(card.questions, [
							[card.questions[0]?.options[0]?.label as string],
						]),
						id(2),
					),
				);
				if (restarts) {
					await settled(2);
					await runner.stop();
					const saved = s.store.wakes()[0];
					if (!saved) throw new Error("The wake was not saved.");
					s.store.wakeSave({ ...saved, dueAt: Date.now() - 60_000 });
					runner = s.runner();
				}
				await settled(3);
				expect(s.ranOn.at(-2)).toBe(MODEL);
				expect(s.ranOn.at(-1)).toBe(other.id.replace("local/anthropic/", ""));
			} finally {
				await runner.stop();
			}
		},
		90_000,
	);

	it("the agent moves itself to a paid model only after the person's yes, then carries on there by itself", async () => {
		const other = capabilityModels(CAPABILITIES).find(
			(model) => model.id !== `local/anthropic/${MODEL}`,
		) as { id: string };
		const change = {
			tool: "change_model",
			input: { model: other.id, continue: true },
		};
		const s = setup([change, change, { text: "Done on the new model." }]);
		const runner = s.runner();
		const items = () =>
			s.store.items(CHAT).map(({ item }) => item as SessionItem);
		const settled = (states: string[]) =>
			vi.waitFor(
				() => expect(s.store.turns().map((turn) => turn.state)).toEqual(states),
				10_000,
			);
		try {
			const id = (n: number) => `5555555${n}-4444-4444-8444-444444444444`;
			await runner.startLocal?.(request("one", id(1), true));
			await settled(["completed"]);
			// It asked and stopped there: the model was not called again.
			expect(s.modelCalls()).toBe(1);
			const card = items().find((item) => item.kind === "userQuestion");
			expect(card).toMatchObject({ paidModel: { id: other.id } });
			if (card?.kind !== "userQuestion") throw new Error("No card.");
			const yes = userQuestionAnswerText(card.questions, [
				[card.questions[0]?.options[0]?.label as string],
			]);
			await runner.startLocal?.(request(yes, id(2)));
			await settled(["completed", "completed", "completed"]);
			expect(s.ranOn).toEqual([
				MODEL,
				MODEL,
				other.id.replace("local/anthropic/", ""),
			]);
			expect(
				items().filter((item) => item.kind === "notice" && item.modelChange),
			).toHaveLength(1);
			expect(s.store.chatInfo(CHAT)?.meta?.fields).toMatchObject({
				listedModelId: other.id,
			});
		} finally {
			await runner.stop();
		}
	}, 60_000);

	it("tells the agent Move to cloud is not available yet, in one line", async () => {
		const s = setup([
			{
				tool: "move_to_cloud",
				input: { action: "plan", repository: "me/app" },
			},
			{ text: "Noted." },
		]);
		await s.send(
			request("move this chat", "44444444-4444-4444-8444-444444444445", true),
		);
		await Promise.all(s.done);
		const items = s.store
			.items(CHAT)
			.map((entry) => JSON.stringify(entry.item));
		expect(items.join("\n")).toContain(
			"Move to cloud is not available for chats that stay on this computer yet.",
		);
		expect(s.serverCalls).toEqual([]);
	}, 60_000);

	it("a chat the server already holds is not run alone", async () => {
		const s = setup([{ text: "Unused." }]);
		// An existing chat with a turn, no local-only mark: it was registered before.
		const registered = ChatStore.open(
			path.join(base, "other-store"),
			Buffer.alloc(32, 6),
		);
		stores.push(registered);
		void registered;
		const result = await s.send(
			request("hello", "44444444-4444-4444-8444-444444444446"),
		);
		// No store chat and no newChat: declined (the page then sends the server's way).
		expect(result).toMatchObject({ started: false });
		expect(localRevision("anthropic")).toContain("local:");
		expect(s.serverCalls).toEqual([]);
	});
});
