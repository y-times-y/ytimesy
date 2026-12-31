import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENVIRONMENT_SETUP_PROMPT } from "../../domain/environment-setup";
import type { LocalBrowserLink } from "../../domain/local-browser";
import { localRevision, localRouteId } from "../../domain/local-route";
import {
	FAKE_DEVICE,
	FAKE_TURN,
	type FakeRow,
	fakeEdge,
} from "../edge/turn-box-fake-edge";

/**
 * A local chat's turn on the user's computer, claim to finalize
 * (docs/local-execution.md): the real `runApiTurn` through the device runner,
 * the real edge routes over the fake edge's turn table, a real git repository
 * and worktree on disk, the agent's command run in a real shell, and the
 * model reached at the provider's own URL with the user's key (a scripted
 * Anthropic stream). The database adapter is mocked to THROW: a device never
 * reaches one.
 */
const dbCalls = vi.hoisted(() => ({ stacks: [] as string[] }));
vi.mock("../adapters/database", () => ({
	database: () => {
		const error = new Error("The device has no database.");
		dbCalls.stacks.push(error.stack ?? "");
		throw error;
	},
	withDatabaseScope: async (_: unknown, run: () => unknown) => run(),
}));

import { createLocalHooks } from "../../../packages/desktop/src/local/store-chats/local-turn-session";
import { compareChat } from "../../../packages/desktop/src/local/store-chats/parity";
import { ChatStore } from "../../../packages/desktop/src/local/store-chats/store";
import { runDeviceTurn, startDeviceRunner } from "./device-runner";
import type { DeviceExtraTool } from "./device-turn-ports";
import {
	type LocalSendDeps,
	type LocalSendRefusal,
	resumeOutbox as resumeOutbox_,
	startLocalSend,
} from "./local-send";
import { DeviceEdgeClient } from "./turn-box-client";

const KEY = "sk-ant-local-test-key";
const MODEL = "claude-sonnet-5-5";
const PACKET = JSON.stringify({
	scope: "",
	revision: null,
	nestedInstructionFiles: [],
	nestedInstructionFilesTruncated: false,
	instructions: [],
	referencedDocuments: [],
	configuration: [],
	documentLimitReached: false,
	skills: [],
	skillLimitReached: false,
	scopeFiles: [],
	scopeFilesTruncated: false,
	scopeFilesUnavailable: false,
	unreadableFiles: [],
});
void PACKET;

type ModelStep =
	| { text: string }
	| { tool: string; input: Record<string, unknown> };

/** One Anthropic Messages API stream for a step. */
/** One OpenAI Responses API stream with a text answer (xAI's API). */
function responsesStream(text: string, model: string) {
	const event = (data: object) =>
		`event: ${(data as { type: string }).type}\ndata: ${JSON.stringify(data)}\n\n`;
	const message = {
		type: "message",
		id: "msg_1",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const body =
		event({
			type: "response.created",
			response: { id: "resp_1", created_at: 1, model, service_tier: null },
		}) +
		event({
			type: "response.output_item.added",
			output_index: 0,
			item: { ...message, status: "in_progress", content: [] },
		}) +
		event({
			type: "response.output_text.delta",
			item_id: "msg_1",
			output_index: 0,
			content_index: 0,
			delta: text,
		}) +
		event({
			type: "response.output_item.done",
			output_index: 0,
			item: message,
		}) +
		event({
			type: "response.completed",
			response: {
				id: "resp_1",
				created_at: 1,
				model,
				status: "completed",
				incomplete_details: null,
				service_tier: null,
				usage: {
					input_tokens: 5,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens: 3,
					output_tokens_details: { reasoning_tokens: 0 },
				},
			},
		});
	return new Response(body, {
		headers: { "content-type": "text/event-stream" },
	});
}

function anthropicStream(step: ModelStep, index: number) {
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
	const block =
		"text" in step
			? event("content_block_start", {
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				}) +
				event("content_block_delta", {
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text: step.text },
				})
			: event("content_block_start", {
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
				});
	const end =
		event("content_block_stop", { type: "content_block_stop", index: 0 }) +
		event("message_delta", {
			type: "message_delta",
			delta: {
				stop_reason: "text" in step ? "end_turn" : "tool_use",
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
/** Stores a scenario opened (closed before its folder goes). */
const openStores: ChatStore[] = [];
/** YTIMESY_TEST_LOCAL_FIRST=1 runs every scenario with the local store on (phase 1 dual-write). */
const LOCAL_FIRST = process.env.YTIMESY_TEST_LOCAL_FIRST === "1";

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
	dbCalls.stacks.length = 0;
	// The command runner's per-turn scope lives in /tmp; tests reuse one turn id.
	fs.rmSync(path.join("/tmp/ytimesy-api-command-scopes", FAKE_TURN.id), {
		recursive: true,
		force: true,
	});
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-device-")));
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
	for (const store of openStores.splice(0))
		try {
			store.close();
		} catch {
			// Closed by the test.
		}
	fs.rmSync(base, { recursive: true, force: true });
});

async function scenario(input: {
	model: ModelStep[];
	/** The person's message (default: "add a file"). */
	prompt?: string;
	/** Items before the person's message, as an earlier turn left them. */
	history?: unknown[];
	key?: string | null;
	allowed?: (folder: string) => boolean;
	env?: Record<string, string>;
	onModel?: (n: number, edge: Awaited<ReturnType<typeof fakeEdge>>) => void;
	/** Sees each port call the turn makes (op and arguments). */
	onPort?: (op: string, args: unknown) => void;
	/** The provider this computer reaches (default Anthropic) and its model. */
	provider?: "anthropic" | "xai" | "codex";
	modelId?: string;
	/** The edge's answers to helper operations (subagent port), by dep. */
	subagent?: Record<string, (args: unknown[]) => unknown>;
	/** The user's harness variant, as the edge answers. */
	variant?: Record<string, unknown>;
	/** The helper's parents (the lead first), as the edge answers. */
	ancestors?: unknown[];
	/** The chat as the edge describes it (a helper's role, fork, parent). */
	owner?: Record<string, unknown>;
	/** The desktop app's built-in browser (the agent's browser tools drive it). */
	browser?: LocalBrowserLink;
	/** Tools the desktop app adds to its chats (app_customize, allowed plugins). */
	extraTools?: () => Promise<readonly DeviceExtraTool[]>;
	/** The local store beside the server (phase 1); default: on when YTIMESY_TEST_LOCAL_FIRST=1. */
	localStore?: boolean;
	/** Phase 3: sends are registered without their text and the server stores no content. */
	contentFree?: boolean;
	/** What the edge answers for the chat's project secrets. */
	secrets?: {
		secrets: { name: string; kind: string; value: string }[];
		names: { name: string; kind: string }[];
	};
}) {
	const edge = await fakeEdge({ users: "", deviceUsers: FAKE_TURN.user_id });
	const queued: FakeRow = {
		...edge.row,
		state: "queued",
		executor: "device",
		device_id: FAKE_DEVICE,
		connection_id: null,
		connection_revision: localRevision(input.provider ?? "anthropic"),
		model_id: input.modelId ?? MODEL,
		messages: [{ role: "user", content: input.prompt ?? "add a file" }],
		// The turn's own items start with the item its row names.
		items_from: "m1",
		items: [
			...((input.history ?? []) as never[]),
			{ kind: "userMessage", id: "m1", text: input.prompt ?? "add a file" },
		] as never,
	};
	edge.row.state = "completed";
	edge.deviceQueue.push(queued);
	const owner = {
		id: FAKE_TURN.session_id,
		userId: FAKE_TURN.user_id,
		projectId: "p1",
		workspaceId: "w1",
		harness: "api",
		providerRef: null,
		parentSessionId: null,
		title: "Add a file",
		briefing: null,
		items: [],
		listedModelId: null,
		turnStatus: "running",
		status: "ready",
		taskPrompt: null,
		taskState: null,
		taskPlacement: null,
		taskAccess: null,
		taskSummary: null,
		taskReviewState: null,
		taskBranch: null,
		createdAt: "",
		updatedAt: "",
		...input.owner,
	};
	const defaults: Record<string, unknown> = {
		importedSessions: [],
		lifecycleContinuations: [],
		pluginSkillIndex: [],
		isDevEvalUser: false,
		peerInboxRead: [],
		coordinateTurn: true,
		projectSecretNames: { names: [] },
		sessionMetadata: owner,
		devicePlacement: { folder: repo },
		canvasRevision: 2,
		deviceProjectSecrets: input.secrets ?? { secrets: [], names: [] },
		deviceMarkPushRequested: true,
		sessionAncestors: input.ancestors ?? [],
	};
	const ports = edge.state.ports as Record<string, unknown>;
	// The helper operations (subagent-tools deps) the edge answers.
	ports.subagent = async (args: { dep: string; args: unknown[] }) => {
		input.onPort?.("subagent", args);
		const answer = input.subagent?.[args.dep];
		if (answer) return answer(args.args);
		if (args.dep === "ancestors") return input.ancestors ?? [];
		// The lead's tree: the lead (the last ancestor) and this helper.
		if (args.dep === "tree")
			return input.ancestors?.length
				? [
						{
							...owner,
							agentRole: null,
							agentFork: null,
							...(input.ancestors.at(-1) as object),
						},
						owner,
					]
				: [];
		return null;
	};
	// A helper's step count and its helpers' use (main's helperStep port).
	ports.helperStep = async (args: { op: string }) => {
		input.onPort?.("helperStep", args);
		return args.op === "record" ? { steps: 1, budget: null } : [];
	};
	// The edge records a refused push as the cloud's proxy does (a row).
	ports.deviceRefusedPush = async (args: Record<string, string>) => ({
		id: "55555555-5555-4555-8555-555555555555",
		...args,
	});
	for (const op of [
		...Object.keys(defaults),
		"projectYMode",
		"conversationPointCodeRef",
		"verificationBaseline",
		"preparedCheckoutDirectory",
		"projectDerivedValue",
		"sessionDerivedValue",
		"pluginSkillBody",
		"harnessVariant",
		"savePreparedCheckoutDirectory",
		"saveSessionDerivedValue",
		"archiveContext",
		"releaseHeldTaskEvents",
		"analytics",
		"userHubNote",
		"crewWaiting",
	])
		ports[op] = async () => defaults[op] ?? null;
	if (input.variant) ports.harnessVariant = async () => input.variant;
	// Memory is off for this user: its mode read answers null.
	ports.memory = async () => null;
	// The real handlers refuse a device's machine ports; so does this fake.
	for (const op of ["commitTurn", "writeSecretsToVm", "ensureCodePoint"])
		ports[op] = async () => {
			throw new Error(`${op} must not reach the edge from a device`);
		};

	const requests: string[] = [];
	/** Simulated round trip to the edge (ms) added to each edge call; the model is reached directly. */
	const net = { rtt: 0 };
	/** When each model step's request arrived (epoch ms). */
	const modelAt: number[] = [];
	const modelKeys: string[] = [];
	const offeredTools: string[][] = [];
	/** Each request body the model received (Anthropic). */
	const bodies: string[] = [];
	let modelCalls = 0;
	const fetchAll = (async (target: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			String(target instanceof Request ? target.url : target),
		);
		if (url.hostname === "chatgpt.com") {
			// The ChatGPT plan's Codex backend (device-codex.ts).
			const headers = new Headers(init?.headers ?? {});
			modelKeys.push(
				(headers.get("authorization") ?? "").replace(/^Bearer /, ""),
			);
			if (url.pathname === "/backend-api/codex/models")
				return Response.json({
					models: [{ slug: input.modelId, display_name: "Plan model" }],
				});
			if (url.pathname !== "/backend-api/codex/responses")
				throw new Error(`unexpected ChatGPT request ${url.pathname}`);
			modelCalls += 1;
			const step = input.model[Math.min(modelCalls, input.model.length) - 1];
			return responsesStream(
				"text" in (step as object) ? (step as { text: string }).text : "",
				input.modelId ?? "gpt",
			);
		}
		if (url.hostname === "api.x.ai") {
			// xAI's own API: OpenAI's Responses API (a text step only here).
			if ((init?.method ?? "GET") === "GET")
				return Response.json({ id: input.modelId, object: "model" });
			modelCalls += 1;
			const headers = new Headers(init?.headers ?? {});
			modelKeys.push(
				(headers.get("authorization") ?? "").replace(/^Bearer /, ""),
			);
			const raw = typeof init?.body === "string" ? init.body : "";
			offeredTools.push(
				((JSON.parse(raw || "{}").tools ?? []) as { name: string }[]).map(
					(tool) => tool.name,
				),
			);
			const step = input.model[Math.min(modelCalls, input.model.length) - 1];
			return responsesStream(
				"text" in (step as object) ? (step as { text: string }).text : "",
				input.modelId ?? "grok",
			);
		}
		if (url.hostname === "api.anthropic.com") {
			if (!url.pathname.startsWith("/v1/models/")) modelCalls += 1;
			const headers = new Headers(
				init?.headers ?? (target instanceof Request ? target.headers : {}),
			);
			modelKeys.push(headers.get("x-api-key") ?? "");
			const raw = typeof init?.body === "string" ? init.body : "";
			// The model's details (its context window): not a step.
			if (url.pathname.startsWith("/v1/models/"))
				return Response.json({ id: MODEL, type: "model", display_name: MODEL });
			bodies.push(raw);
			offeredTools.push(
				((JSON.parse(raw || "{}").tools ?? []) as { name: string }[]).map(
					(tool) => tool.name,
				),
			);
			modelAt.push(Date.now());
			input.onModel?.(modelCalls, edge);
			const step = input.model[Math.min(modelCalls, input.model.length) - 1];
			return anthropicStream(step as ModelStep, modelCalls);
		}
		let next = init;
		if (typeof next?.body === "string") {
			const headers = new Headers(next.headers);
			headers.set(
				"content-length",
				String(new TextEncoder().encode(next.body).length),
			);
			next = { ...next, headers };
		}
		let label = url.pathname.replace("/box/v1/", "");
		if (url.pathname.endsWith("/port") && typeof next?.body === "string")
			label = `port:${(JSON.parse(next.body) as { op: string }).op}`;
		requests.push(label);
		if (net.rtt) await new Promise((resolve) => setTimeout(resolve, net.rtt));
		return edge.fetchEdge(target, next);
	}) as typeof fetch;

	const client = new DeviceEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.deviceIdentity,
		fetch: fetchAll,
		now: () => edge.state.now,
		socket: async () => {
			throw new Error("no socket in this test");
		},
	});
	const env = {
		...process.env,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		YTIMESY_STATE_DIR: path.join(base, "state"),
		GIT_CONFIG_NOSYSTEM: "1",
		...input.env,
	};
	const store =
		(input.localStore ?? LOCAL_FIRST)
			? ChatStore.open(path.join(base, "chat-store"), Buffer.alloc(32, 7))
			: null;
	if (store) openStores.push(store);
	const warnings: string[] = [];
	/** What the app would record in its diagnostics log: operation and error class only. */
	const storeFailures: { operation: string; errorClass: string }[] = [];
	const local = store
		? createLocalHooks({
				store,
				epoch: "test-launch",
				userId: FAKE_TURN.user_id,
				verify: true,
				...(input.contentFree ? { contentFree: true } : {}),
				warn: (line) => warnings.push(line),
				onWriteFailure: (operation, errorClass) =>
					storeFailures.push({ operation, errorClass }),
			})
		: null;
	const turnOptions = () => ({
		...(local ? { local } : {}),
		logins: {
			apiKey: async (provider) =>
				provider === (input.provider ?? "anthropic")
					? input.key === undefined
						? KEY
						: input.key
					: null,
		},
		allowed: input.allowed ?? ((folder) => folder === repo),
		fetch: fetchAll,
		env,
		...(input.browser ? { browser: input.browser } : {}),
		...(input.extraTools ? { extraTools: input.extraTools } : {}),
	});
	const run = async () => {
		const session = await client.claim();
		if (!session) throw new Error("nothing was claimed");
		return runDeviceTurn(session, turnOptions());
	};
	/** A send from the app's own window (local-first phase 2): starts at once, registers in parallel. */
	const sendLocal = (
		request: Parameters<typeof startLocalSend>[1],
		extra: {
			refused?: (refusal: LocalSendRefusal) => void;
			granted?: LocalSendDeps["granted"];
			wait?: LocalSendDeps["wait"];
			grantWaitMs?: number;
			retryMs?: number;
			now?: () => number;
			done?: Promise<unknown>[];
			/** Keep the send in the outbox while the server cannot be reached. */
			outbox?: boolean;
			attachmentDirectory?: string;
		} = {},
	) => {
		if (!local?.send) throw new Error("the local store is off");
		return startLocalSend(
			{
				client,
				store: local.send.store,
				...(extra.outbox ? { outbox: local.send.outgoing } : {}),
				...(extra.attachmentDirectory
					? { attachmentDirectory: extra.attachmentDirectory }
					: {}),
				userId: FAKE_TURN.user_id,
				lastRoute: local.send.lastRoute,
				portCache: local.send.portCache,
				...(local.send.contentFree
					? { contentFree: local.send.contentFree }
					: {}),
				run: (session) => {
					const ended = runDeviceTurn(session, turnOptions());
					extra.done?.push(ended.catch(() => undefined));
					return ended;
				},
				refused: extra.refused ?? (() => undefined),
				...(extra.granted ? { granted: extra.granted } : {}),
				...(extra.wait ? { wait: extra.wait } : {}),
				...(extra.grantWaitMs ? { grantWaitMs: extra.grantWaitMs } : {}),
				...(extra.retryMs ? { retryMs: extra.retryMs } : {}),
				...(extra.now ? { now: extra.now } : {}),
			},
			request,
		);
	};
	const resumeOutbox = (input: {
		live: ReadonlySet<string>;
		refused?: (refusal: LocalSendRefusal) => void;
	}) => {
		if (!local?.send) throw new Error("the local store is off");
		return resumeOutbox_({
			client,
			store: local.send.store,
			outbox: local.send.outgoing,
			live: input.live,
			refused: input.refused ?? (() => undefined),
		});
	};
	return {
		net,
		modelAt,
		sendLocal,
		resumeOutbox,
		store,
		warnings,
		storeFailures,
		edge,
		run,
		requests,
		modelKeys,
		offeredTools,
		bodies,
		modelCalls: () => modelCalls,
		client,
		fetchAll,
	};
}

const worktree = () =>
	path.join(
		base,
		"code",
		".ytimesy-worktrees",
		`app-${FAKE_TURN.session_id.slice(0, 8)}`,
	);

describe("a local chat's turn on this computer", () => {
	it("with the local store on, writes the turn there too and the parity checker agrees with the server", async () => {
		const s = await scenario({
			localStore: true,
			model: [
				{ tool: "bash", input: { command: "echo hello > hello.txt" } },
				{ text: "Added hello.txt." },
			],
		});
		expect(await s.run()).toBe("completed");
		expect(s.edge.row.state).toBe("completed");
		const store = s.store as ChatStore;
		const server = (s.edge.row.items as unknown[]).map((item) => ({ item }));
		const report = compareChat(store, FAKE_TURN.session_id, server);
		expect(report).toMatchObject({
			ok: true,
			serverItems: server.length,
			localItems: server.length,
			idMismatches: 0,
			contentMismatches: 0,
		});
		expect(server.length).toBeGreaterThan(2);
		// The turn and the chat settled; nothing was flagged; the model history is there.
		expect(store.turns()).toEqual([
			expect.objectContaining({ id: FAKE_TURN.id, state: "completed" }),
		]);
		expect(store.chats()[0]).toMatchObject({
			state: "idle",
			incomplete: false,
		});
		expect(store.messages(FAKE_TURN.session_id).length).toBe(
			(s.edge.row.messages as unknown[]).length,
		);
		// The step boundaries read the server's copy back: the in-turn parity said OK.
		expect(store.parityResults()).toEqual([
			expect.objectContaining({ ok: true, mismatches: 0 }),
		]);
		expect(store.integrity()).toBe("ok");
		expect(s.warnings).toEqual([]);
		expect(dbCalls.stacks).toEqual([]);
	}, 60_000);

	it("a local write that fails never fails the turn, and the copy is marked incomplete", async () => {
		const s = await scenario({
			localStore: true,
			model: [{ text: "Fine." }],
		});
		// The store is gone before the turn: every local write throws.
		(s.store as ChatStore).close();
		expect(await s.run()).toBe("completed");
		expect(s.edge.row.state).toBe("completed");
		// One content-free warning per operation, never the content.
		expect(s.warnings.length).toBeGreaterThan(0);
		expect(s.warnings.join("\n")).toMatch(/local-store-warning op=/);
		expect(s.warnings.join("\n")).not.toContain("add a file");
	}, 60_000);

	describe("a store that fails at any phase of a turn never fails the turn", () => {
		const TOOL_THEN_ANSWER = [
			{ tool: "bash", input: { command: "echo hello > hello.txt" } },
			{ text: "Added hello.txt." },
		] as never;

		// The store is closed when the model's request N arrives: 1 is after the
		// turn's start and its first receipt; 2 is after the tool's result and the
		// checkpoint, with only the finalize left.
		for (const [phase, closeAt] of [
			["progress and tool results (after the first receipt)", 1],
			["the checkpoint and finalize (after the tool's result)", 2],
		] as const) {
			it(`closed at ${phase}`, async () => {
				let closer: (() => void) | undefined;
				const s = await scenario({
					localStore: true,
					model: TOOL_THEN_ANSWER,
					onModel: (n) => {
						if (n === closeAt) closer?.();
					},
				});
				closer = () => (s.store as ChatStore).close();
				expect(await s.run()).toBe("completed");
				expect(s.edge.row.state).toBe("completed");
				expect(s.storeFailures.length).toBeGreaterThan(0);
				const log = s.warnings.join("\n");
				expect(log).toMatch(/local-store-warning op=/);
				expect(log).not.toContain("hello");
				expect(log).not.toContain("add a file");
			}, 60_000);
		}

		const fails: [
			string,
			(
				| "receiveTurn"
				| "checkpoint"
				| "appendProgress"
				| "finalizeTurn"
				| "setChatMeta"
			),
		][] = [
			["the first receipt", "receiveTurn"],
			["a checkpoint", "checkpoint"],
			["progress", "appendProgress"],
			["the finalize", "finalizeTurn"],
			["the chat's route note", "setChatMeta"],
		];
		for (const [label, method] of fails) {
			it(`throws mid-write in ${label}`, async () => {
				const s = await scenario({
					localStore: true,
					model: TOOL_THEN_ANSWER,
				});
				const store = s.store as ChatStore;
				vi.spyOn(store, method).mockImplementation(() => {
					throw new Error("secret chat text must not be logged");
				});
				expect(await s.run()).toBe("completed");
				expect(s.edge.row.state).toBe("completed");
				expect(s.storeFailures.length).toBeGreaterThan(0);
				expect(s.warnings.join("\n")).not.toContain("secret chat text");
				if (method === "finalizeTurn")
					expect(store.sendState(FAKE_TURN.session_id)?.incomplete).toBe(true);
			}, 60_000);
		}

		it("a disk-full error on every write never fails the turn, and the copy is marked", async () => {
			const s = await scenario({
				localStore: true,
				model: TOOL_THEN_ANSWER,
			});
			const store = s.store as ChatStore;
			const full = () => {
				const error = new Error("database or disk is full");
				error.name = "SqliteError";
				throw error;
			};
			for (const method of [
				"receiveTurn",
				"checkpoint",
				"appendProgress",
				"finalizeTurn",
				"setChatMeta",
				"claimCall",
				"completeCall",
			] as const)
				vi.spyOn(store, method).mockImplementation(full);
			expect(await s.run()).toBe("completed");
			expect(s.edge.row.state).toBe("completed");
			expect(s.storeFailures.map((f) => f.errorClass)).toContain("SqliteError");
			expect(s.warnings.join("\n")).not.toContain("disk is full");
			expect(store.sendState(FAKE_TURN.session_id)?.incomplete).toBe(true);
		}, 60_000);

		it("the hooks answer for a closed store without throwing (imported chat, send reads, move mark)", async () => {
			const s = await scenario({ localStore: true, model: [{ text: "Hi." }] });
			expect(await s.run()).toBe("completed");
			const store = s.store as ChatStore;
			const hooks = createLocalHooks({
				store,
				epoch: "again",
				userId: FAKE_TURN.user_id,
				warn: () => undefined,
			});
			store.close();
			const chat = FAKE_TURN.session_id;
			expect(hooks.importedChat?.(chat)).toBe(false);
			expect(hooks.history?.markMoved?.(chat)).toBeUndefined();
			const send = hooks.send;
			expect(send?.lastRoute(chat)).toBeUndefined();
			expect(send?.chatState(chat)).toBeNull();
			expect(send?.store.chat(chat)).toBeNull();
			expect(send?.store.messages(chat)).toBeNull();
			expect(send?.store.imported?.(chat)).toBe(false);
			expect(send?.store.lastTurn(chat)).toBeNull();
			expect(() => send?.store.discardTurn(chat, "t")).not.toThrow();
		}, 60_000);

		it("a send from the window with a closed store goes the server's way instead of failing", async () => {
			const CHAT = FAKE_TURN.session_id;
			const route = localRouteId("anthropic", MODEL);
			const s = await scenario({
				localStore: true,
				owner: { listedModelId: route },
				model: [{ text: "First." }, { text: "Second." }],
			});
			expect(await s.run()).toBe("completed");
			(s.store as ChatStore).close();
			const answer = await s.sendLocal({
				sentBy: "person",
				chatId: CHAT,
				text: "and now this",
				modelId: route,
				clientTurnId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
				messageId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
			});
			expect(answer).toMatchObject({ started: false });
		}, 60_000);
	});

	it("runs a command in the chat's worktree, commits there, and uses the local key", async () => {
		const s = await scenario({
			model: [
				{
					tool: "bash",
					input: { command: "echo hello > hello.txt" },
				},
				{ text: "Added hello.txt." },
			],
		});
		const outcome = await s.run();
		expect(outcome).toBe("completed");
		expect(s.edge.row.state).toBe("completed");
		// The work is in the chat's worktree, committed on its own branch.
		expect(fs.readFileSync(path.join(worktree(), "hello.txt"), "utf8")).toBe(
			"hello\n",
		);
		const branch = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
		expect(git(repo, "log", "--format=%s", "-1", branch)).toBe("Add a file");
		expect(git(repo, "show", "--name-only", "--format=", branch)).toContain(
			"hello.txt",
		);
		// The user's own checkout is untouched.
		expect(fs.existsSync(path.join(repo, "hello.txt"))).toBe(false);
		expect(git(repo, "branch", "--show-current")).toBe("main");
		expect(git(repo, "status", "--porcelain")).toBe("");
		// The model was reached directly with the key from this computer.
		expect(s.modelCalls()).toBe(2);
		expect(new Set(s.modelKeys)).toEqual(new Set([KEY]));
		expect(s.requests.some((label) => label.startsWith("model/"))).toBe(false);
		// Helpers run on this computer too; the cloud machine's environment
		// setup is not offered here.
		expect(s.offeredTools[0]).toEqual(
			expect.arrayContaining(["agent", "agent_send"]),
		);
		expect(s.offeredTools[0]).not.toContain("save_project_environment");
		expect(s.offeredTools[0]).toContain("bash");
		// The chat shows the commit notice; nothing reached a database.
		expect(JSON.stringify(s.edge.row.items)).toContain("on this computer");
		// ...and the files the commit changed, as the turn's diff.
		const saved = s.edge.row.items as unknown as {
			kind: string;
			id: string;
			changes?: { path: string; change: string; preview: string | null }[];
		}[];
		const diff = saved.find((item) => item.id.endsWith(":changes"));
		expect(diff?.kind).toBe("fileChange");
		expect(diff?.changes?.map((c) => [c.path, c.change])).toEqual([
			["hello.txt", "add"],
		]);
		expect(diff?.changes?.[0]?.preview).toContain("+hello");
		expect(dbCalls.stacks).toEqual([]);
		expect(s.requests[0]).toBe("device/claim");
	}, 60_000);

	describe("the chat's branch (decided once, told to the agent, never silently changed)", () => {
		const BRANCH = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
		const lineOf = (branch: string) =>
			`Git: this chat's branch is \`${branch}\`. Commit on it; do not rename it or switch to another branch.`;
		const count = (body: string, text: string) =>
			body.split(JSON.stringify(text).slice(1, -1)).length - 1;
		/** The chat's next message, as the server queues it after a finished turn. */
		const queueTurn = (
			s: Awaited<ReturnType<typeof scenario>>,
			id: string,
			text: string,
		) =>
			s.edge.deviceQueue.push({
				...s.edge.row,
				id,
				state: "queued",
				executor: "device",
				device_id: FAKE_DEVICE,
				connection_id: null,
				connection_revision: localRevision("anthropic"),
				model_id: MODEL,
				messages: [
					{ role: "user", content: "add a file" },
					{ role: "assistant", content: "Done." },
					{ role: "user", content: text },
				],
				items_from: `m-${id.slice(0, 4)}`,
				items: [
					{ kind: "userMessage", id: `m-${id.slice(0, 4)}`, text },
				] as never,
			});

		it("tells the agent its branch, follows its own `git branch -m` in the commit, and tells it once what a user switch changed", async () => {
			const s = await scenario({
				localStore: true,
				model: [
					{
						tool: "bash",
						input: {
							command: "git branch -m feature/renamed && echo x > x.txt",
						},
					},
					{ text: "Renamed and added x.txt." },
					{ text: "Second turn." },
					{ text: "Third turn." },
				],
			});
			expect(await s.run()).toBe("completed");
			// Turn 1: the agent was told the name exactly, once, in every request.
			for (const body of s.bodies) expect(count(body, lineOf(BRANCH))).toBe(1);
			expect(s.bodies.join("")).not.toContain("changed from");
			// The commit landed on the branch the agent renamed to; nothing on the old name.
			expect(git(repo, "log", "-1", "--format=%s", "feature/renamed")).toBe(
				"Add a file",
			);
			expect(git(repo, "branch", "--list", BRANCH)).toBe("");
			const store = s.store as ChatStore;
			expect(store.chatInfo(FAKE_TURN.session_id)?.meta?.recordedBranch).toBe(
				"feature/renamed",
			);
			// Between turns the user moves the worktree to another branch.
			git(worktree(), "switch", "--quiet", "-c", "user/switched");
			queueTurn(s, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "carry on");
			const before = s.bodies.length;
			expect(await s.run()).toBe("completed");
			const second = s.bodies.slice(before);
			const change =
				"Git: this chat's branch changed from `feature/renamed` to `user/switched`; `user/switched` is the chat's branch now. Commit on it.";
			expect(count(second[0] ?? "", lineOf("user/switched"))).toBe(1);
			expect(count(second[0] ?? "", change)).toBe(1);
			expect(second.join("")).not.toContain(lineOf(BRANCH));
			expect(store.chatInfo(FAKE_TURN.session_id)?.meta?.recordedBranch).toBe(
				"user/switched",
			);
			// Third turn: nothing changed, so no change note.
			queueTurn(s, "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "and again");
			const mark = s.bodies.length;
			expect(await s.run()).toBe("completed");
			const third = s.bodies.slice(mark).join("");
			expect(third).toContain(lineOf("user/switched"));
			expect(third).not.toContain("changed from");
			expect(s.warnings).toEqual([]);
		}, 90_000);

		it("picks a free name before the turn when a stale branch has the usual one, and commits there", async () => {
			git(repo, "branch", BRANCH);
			const s = await scenario({
				localStore: true,
				model: [
					{ tool: "bash", input: { command: "echo hello > hello.txt" } },
					{ text: "Added hello.txt." },
				],
			});
			expect(await s.run()).toBe("completed");
			const free = `${BRANCH}-2`;
			expect(git(worktree(), "branch", "--show-current")).toBe(free);
			for (const body of s.bodies) {
				expect(count(body, lineOf(free))).toBe(1);
				expect(body).toContain(
					`another branch already had this chat's usual name, so its branch is \`${free}\`.`,
				);
			}
			expect(git(repo, "log", "-1", "--format=%s", free)).toBe("Add a file");
			// The stale branch is exactly where it was.
			expect(git(repo, "rev-parse", BRANCH)).toBe(
				git(repo, "rev-parse", "main"),
			);
			expect(
				(s.store as ChatStore).chatInfo(FAKE_TURN.session_id)?.meta
					?.recordedBranch,
			).toBe(free);
		}, 60_000);
	});

	it("drives the desktop app's built-in browser from a local chat's tools, for that chat and turn only", async () => {
		const asked: { chat: string; turn: string; call: unknown }[] = [];
		let ended = 0;
		const s = await scenario({
			browser: {
				turn: (chat, turn) => ({
					call: async (call) => {
						asked.push({ chat, turn, call });
						return call.action === "tool"
							? {
									url: "http://localhost:3000/",
									title: "App",
									text: "Hi",
									elements: [{ ref: "e5", role: "button", name: "Go" }],
								}
							: {
									url: "http://localhost:3000/",
									title: "App",
									status: "loaded",
								};
					},
					end: () => {
						ended++;
					},
				}),
			},
			model: [
				{ tool: "browser_open", input: { url: "http://localhost:3000/" } },
				{ tool: "browser_js", input: { expression: "document.title" } },
				{ tool: "browser_click", input: { x: 5, y: 6 } },
				{ text: "Checked the page." },
			],
		});
		expect(await s.run()).toBe("completed");
		expect(
			asked.map((entry) => (entry.call as { action: string }).action),
		).toEqual(["open", "tool", "tool"]);
		expect(new Set(asked.map((entry) => entry.chat))).toEqual(
			new Set([FAKE_TURN.session_id]),
		);
		expect(new Set(asked.map((entry) => entry.turn)).size).toBe(1);
		expect(ended).toBe(1);
		// The model is offered the cloud's browser tools plus the interaction ones.
		expect(s.offeredTools[0]).toEqual(
			expect.arrayContaining([
				"browser_open",
				"browser_screenshot",
				"browser_inspect",
				"browser_js",
				"browser_click",
				"browser_fill",
				"browser_type",
			]),
		);
		expect(s.offeredTools[0]).not.toContain("browser_execute");
		expect(s.offeredTools[0]).not.toContain("browser_snapshot");
		const calls = (
			s.edge.row.items as { kind?: string; tool?: string }[]
		).filter((item) => item.kind === "dynamicToolCall");
		expect(calls.map((item) => item.tool)).toEqual(
			expect.arrayContaining(["browser_open", "browser_js", "browser_click"]),
		);
	}, 60_000);

	it("lets a chat on the desktop app change the app itself: app_customize with its rule, run by the app, instead of open_customize", async () => {
		const calls: unknown[] = [];
		const s = await scenario({
			prompt: "make ytimesy's background Mario-style",
			model: [
				{
					tool: "app_customize",
					input: {
						action: "write",
						path: "styles/mario.css",
						content: ":root { --app-bg: skyblue; }",
					},
				},
				{ text: "Changed the app's background." },
			],
			extraTools: async () => [
				{
					name: "app_customize",
					description: "Change ytimesy itself.",
					inputSchema: { type: "object", properties: {} },
					builtIn: true,
					call: async (input) => {
						calls.push(input);
						return JSON.stringify({
							changed: true,
							action: "write",
							path: "styles/mario.css",
							before: "abc1234",
							safeMode: false,
						});
					},
				},
			],
		});
		expect(await s.run()).toBe("completed");
		expect(s.offeredTools[0]).toContain("app_customize");
		expect(s.offeredTools[0]).not.toContain("open_customize");
		expect(s.bodies[0]).toContain(
			'call app_customize with action \\"guide\\" first',
		);
		expect(s.bodies[0]).not.toContain("[Plugin] Change ytimesy itself.");
		expect(calls).toEqual([
			{
				action: "write",
				path: "styles/mario.css",
				content: ":root { --app-bg: skyblue; }",
			},
		]);
		const call = (
			s.edge.row.items as { kind?: string; tool?: string; output?: string }[]
		).find((item) => item.tool === "app_customize");
		expect(call?.output).toContain('"changed": true');
	}, 60_000);

	it("offers open_customize and its rule in a local chat; a call shows the card's request", async () => {
		const s = await scenario({
			model: [
				{
					tool: "open_customize",
					input: { request: "Make ytimesy's sidebar compact" },
				},
				{ text: "Opened Customize for that." },
			],
		});
		expect(await s.run()).toBe("completed");
		expect(s.offeredTools[0]).toContain("open_customize");
		expect(s.bodies[0]).toContain(
			"Customize in the desktop app (Settings, Mods)",
		);
		const call = (
			s.edge.row.items as { kind?: string; tool?: string; input?: string }[]
		).find((item) => item.tool === "open_customize");
		expect(call?.kind).toBe("dynamicToolCall");
		expect(JSON.parse(call?.input ?? "{}").request).toBe(
			"Make ytimesy's sidebar compact",
		);
	}, 60_000);

	it("draws a canvas in a local chat, numbered after the chat's saved revisions", async () => {
		const s = await scenario({
			model: [
				{
					tool: "canvas",
					input: { title: "Pricing page", html: "<!doctype html><p>Plans</p>" },
				},
				{ text: "Here is the pricing page." },
			],
		});
		expect(await s.run()).toBe("completed");
		const canvas = (s.edge.row.items as { kind?: string }[]).find(
			(item) => item.kind === "canvas",
		) as { title?: string; revision?: number } | undefined;
		expect(canvas?.title).toBe("Pricing page");
		// Two revisions were saved in earlier turns (the edge's answer).
		expect(canvas?.revision).toBe(3);
		expect(s.requests).toContain("port:canvasRevision");
		expect(s.offeredTools[0]).toContain("canvas");
	}, 60_000);

	it("gives a local chat's commands its project secrets, in memory and hidden from the chat", async () => {
		const value = "tok-live-4c8e1f0a9b";
		const s = await scenario({
			secrets: {
				secrets: [{ name: "API_TOKEN", kind: "runtime", value }],
				names: [{ name: "API_TOKEN", kind: "runtime" }],
			},
			model: [
				{
					tool: "bash",
					input: {
						command:
							'printf "%s" "$API_TOKEN" > used.txt && echo "token is $API_TOKEN"',
					},
				},
				{ text: "Used the token." },
			],
		});
		expect(await s.run()).toBe("completed");
		// The command had the value...
		expect(fs.readFileSync(path.join(worktree(), "used.txt"), "utf8")).toBe(
			value,
		);
		// ...but nothing the chat keeps or the model reads holds it.
		expect(JSON.stringify(s.edge.row.items)).not.toContain(value);
		expect(JSON.stringify(s.edge.row.messages)).not.toContain(value);
		expect(s.requests).toContain("port:deviceProjectSecrets");
		// Kept in memory: no secrets file on this computer.
		const file = "/tmp/ytimesy-secrets/agent.env";
		expect(
			!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(value),
		).toBe(true);
		expect(s.offeredTools[0]).toContain("request_project_secret");
		expect(s.offeredTools[0]).toContain("save_project_secret");
	}, 60_000);

	it("gives secrets to commands on a computer without tmux (the stand-in) too", async () => {
		const value = "tok-shim-77aa01";
		const s = await scenario({
			secrets: {
				secrets: [{ name: "API_TOKEN", kind: "runtime", value }],
				names: [{ name: "API_TOKEN", kind: "runtime" }],
			},
			model: [
				{
					tool: "bash",
					input: { command: 'printf "%s" "$API_TOKEN" > used.txt' },
				},
				{ text: "Done." },
			],
			env: {
				YTIMESY_FORCE_TMUX_SHIM: "1",
				HOME: base,
				YTIMESY_TMUX_DIR: path.join(base, "tmux"),
			},
		});
		expect(await s.run()).toBe("completed");
		expect(fs.readFileSync(path.join(worktree(), "used.txt"), "utf8")).toBe(
			value,
		);
		expect(JSON.stringify(s.edge.row.messages)).not.toContain(value);
	}, 60_000);

	it("runs the agent's commands in an allow-listed environment: npm, git, node and python work, the app's other variables do not arrive", async () => {
		const s = await scenario({
			model: [
				{
					tool: "bash",
					input: {
						command:
							'{ git --version; node -p 1+1; npm --version; python3 -c "print(6*7)"; echo "key=[$XAI_API_KEY][$OPENAI_API_KEY]"; echo "git=$GIT_CONFIG_NOSYSTEM"; } > tools.txt 2>&1',
					},
				},
				{ text: "Done." },
			],
			env: {
				XAI_API_KEY: "xai-app-secret",
				OPENAI_API_KEY: "sk-app-secret",
				HOME: base,
			},
		});
		expect(await s.run()).toBe("completed");
		const out = fs.readFileSync(path.join(worktree(), "tools.txt"), "utf8");
		expect(out).toMatch(/^git version/m);
		expect(out).toMatch(/^2$/m);
		expect(out).toMatch(/^\d+\.\d+\.\d+/m);
		expect(out).toMatch(/^42$/m);
		expect(out).toContain("key=[][]");
		// Git's own settings (identity, config) still reach the command.
		expect(out).toContain("git=1");
	}, 60_000);

	it("asks before the agent pushes to main from a local chat, and pushes nothing itself", async () => {
		const remote = path.join(base, "remote.git");
		execFileSync("git", ["init", "--bare", "--quiet", remote]);
		fs.appendFileSync(
			path.join(base, "gitconfig"),
			`[url "${remote}"]\n\tinsteadOf = https://github.com/acme/app.git\n`,
		);
		git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
		git(repo, "push", "--quiet", "origin", "main");
		git(repo, "remote", "set-head", "origin", "main");
		const before = git(repo, "rev-parse", "main");
		const s = await scenario({
			model: [
				{
					tool: "bash",
					input: {
						command:
							"echo hello > hello.txt && git add hello.txt && git -c user.name=A -c user.email=a@b.c commit -qm hello && git push origin HEAD:main",
					},
				},
				{
					tool: "request_push_approval",
					input: { repo: "acme/app", branch: "main", summary: "Add hello.txt" },
				},
				{ text: "Asked you to approve the push to main." },
			],
		});
		expect(await s.run()).toBe("completed");
		// The agent's push was refused on this computer, in the proxy's words.
		expect(JSON.stringify(s.edge.row.messages)).toContain(
			"Pushing to main on acme/app needs the user's approval.",
		);
		// The refused push became the request, and its card is in the chat.
		expect(s.requests).toContain("port:deviceRefusedPush");
		expect(s.requests).toContain("port:deviceMarkPushRequested");
		const card = (s.edge.row.items as { kind?: string }[]).find(
			(item) => item.kind === "pushApproval",
		) as { repo?: string; branch?: string } | undefined;
		expect(card?.repo).toBe("acme/app");
		expect(card?.branch).toBe("main");
		// main on GitHub did not move.
		expect(
			execFileSync("git", ["--git-dir", remote, "rev-parse", "main"], {
				encoding: "utf8",
			}).trim(),
		).toBe(before);
	}, 60_000);

	it("offers move_to_cloud, plans from the real worktree, and refuses to move in the plan's own turn (the user's reply is the approval)", async () => {
		const remote = path.join(base, "remote.git");
		git(base, "init", "--quiet", "--bare", remote);
		git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
		git(
			repo,
			"config",
			`url.${remote}.insteadOf`,
			"https://github.com/acme/app.git",
		);
		git(repo, "push", "--quiet", "origin", "main");
		fs.writeFileSync(path.join(repo, ".env"), "TOKEN=abcdef123456\n");
		const s = await scenario({
			model: [
				{ tool: "bash", input: { command: "echo hello > hello.txt" } },
				{ tool: "move_to_cloud", input: { action: "plan" } },
				{ tool: "move_to_cloud", input: { action: "move", planId: "guess" } },
				{ text: "Here is what I would send. Shall I go ahead?" },
			],
		});
		const moves: unknown[] = [];
		(s.edge.state.ports as Record<string, unknown>).deviceMoveCommit = async (
			args: unknown,
		) => {
			moves.push(args);
			return { placed: true };
		};
		expect(await s.run()).toBe("completed");
		expect(s.offeredTools[0]).toContain("move_to_cloud");
		const messages = JSON.stringify(s.edge.row.messages);
		// The plan named the secret, never its value.
		expect(messages).toContain("TOKEN");
		expect(messages).not.toContain("abcdef123456");
		// The move in the same turn was refused, and nothing left the computer.
		expect(messages).toMatch(/not answered|different plan/);
		expect(moves).toEqual([]);
		expect(git(remote, "branch", "--list")).not.toContain("ytimesy/");
	}, 60_000);

	it("keeps move_to_cloud for Y (a project with Y on): Y has no file or shell tools but can move its own chat", async () => {
		const s = await scenario({ model: [{ text: "Hello." }] });
		(s.edge.state.ports as Record<string, unknown>).projectYMode =
			async () => ({
				enabled: true,
				ySquaredId: null,
				computers: [],
			});
		expect(await s.run()).toBe("completed");
		expect(s.offeredTools[0]).toContain("move_to_cloud");
		expect(s.offeredTools[0]).toContain("agent");
		expect(s.offeredTools[0]).not.toContain("bash");
	}, 60_000);

	it("runs a writer helper of a local chat in its fork, and hands its work to the lead", async () => {
		const { forkWriterWorkspace } = await import("../services/subagent-writer");
		const { ensureChatWorktree } = await import("./device-workspace");
		const {
			localWorkspaceDirectory,
			localWorkspaceId,
			localWorkspaceMachines,
		} = await import("./local-workspace-machines");
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
			GIT_CONFIG_NOSYSTEM: "1",
		};
		const LEAD = "99999999-9999-4999-8999-999999999999";
		const lead = await ensureChatWorktree(repo, LEAD, env);
		fs.writeFileSync(path.join(lead.directory, "wip.txt"), "lead's wip\n");
		const fork = await forkWriterWorkspace({
			machines: localWorkspaceMachines({
				env,
				shimDirectory: path.join(base, "bin"),
			}),
			parentVm: localWorkspaceId(lead.directory),
			slug: "ytimesy-ag-writer1",
		});
		const subagentCalls: string[] = [];
		const merged: unknown[] = [];
		const s = await scenario({
			owner: {
				parentSessionId: LEAD,
				providerRef: fork.vm,
				agentRole: "writer",
				taskPlacement: "fork",
				taskAccess: "read_write",
				taskState: "working",
				agentFork: {
					vmId: fork.vm,
					sourceVmId: localWorkspaceId(lead.directory),
					base: fork.base,
					parentHead: fork.parentHead,
				},
			},
			ancestors: [
				{ id: LEAD, providerRef: null, parentSessionId: null, title: "Lead" },
			],
			model: [
				{
					tool: "bash",
					input: { command: "echo parsed > parser.txt && cat wip.txt" },
				},
				{ text: "Wrote parser.txt." },
			],
			onPort: (op, args) => {
				if (op === "helperStep") subagentCalls.push("helperStep");
				if (op !== "subagent") return;
				const call = args as { dep: string; args: unknown[] };
				subagentCalls.push(call.dep);
				if (call.dep === "mergeFork") merged.push(call.args[1]);
			},
		});
		expect(await s.run()).toBe("completed");
		// The computer never reached a database: the step count, the report's
		// family reads and the fork record went through the edge.
		expect(dbCalls.stacks).toEqual([]);
		expect(subagentCalls).toEqual(
			expect.arrayContaining(["helperStep", "ancestors", "tree", "mergeFork"]),
		);
		// The helper worked in its own fork, which saw the lead's work so far.
		expect(
			fs.readFileSync(
				path.join(localWorkspaceDirectory(fork.vm) ?? "", "parser.txt"),
				"utf8",
			),
		).toBe("parsed\n");
		// Its work was applied to the lead's checkout, staged for the lead's
		// own turn commit; the lead's own work (wip.txt) is untouched.
		expect(
			fs.readFileSync(path.join(lead.directory, "parser.txt"), "utf8"),
		).toBe("parsed\n");
		expect(
			execFileSync("git", ["status", "--porcelain"], {
				cwd: lead.directory,
				env,
				encoding: "utf8",
			})
				.split("\n")
				.filter(Boolean)
				.map((line) => line.slice(3))
				.sort(),
		).toEqual(["parser.txt", "wip.txt"]);
		// Its patch was handed to the lead's checkout and recorded.
		const record = merged[0] as {
			patch: { files: string[]; path: string; ref: string } | null;
			patchError: string | null;
		};
		expect(record.patchError).toBeNull();
		expect(record.patch?.files).toEqual(["parser.txt"]);
		// The lead's repository holds the helper's work as a ref.
		const shown = execFileSync(
			"git",
			["show", `${record.patch?.ref}:parser.txt`],
			{ cwd: lead.directory, env, encoding: "utf8" },
		);
		expect(shown).toBe("parsed\n");
		// The report went with finalize, for the edge to file for the lead.
		const finalized = s.edge.state.finalized as {
			state: string;
			report?: { summary: string; eventType: string };
		};
		expect(finalized.report?.eventType).toBe("completed");
		expect(finalized.report?.summary).toContain("parser.txt");
		expect(finalized.report?.summary).toContain(
			"were applied to your checkout",
		);
		// This computer will remove the fork's worktree after the grace period
		// (its branch, with the writer's commits, stays).
		const { helperForkRegistry } = await import("./local-helper-forks");
		const registry = helperForkRegistry({
			YTIMESY_STATE_DIR: path.join(base, "state"),
		});
		const entries = fs
			.readdirSync(registry)
			.map((name) =>
				JSON.parse(fs.readFileSync(path.join(registry, name), "utf8")),
			);
		expect(entries).toEqual([
			expect.objectContaining({
				directory: localWorkspaceDirectory(fork.vm),
				branch: "ytimesy/local-ytimesy-ag-writer1",
			}),
		]);
	}, 60_000);

	it("does not offer the agent tools when the person says not to delegate", async () => {
		const s = await scenario({
			prompt: "Add hello.txt yourself. Do not delegate.",
			model: [
				{ tool: "bash", input: { command: "echo hello > hello.txt" } },
				{ text: "Added hello.txt." },
			],
		});
		expect(await s.run()).toBe("completed");
		expect(s.offeredTools[0]).toContain("bash");
		expect(s.offeredTools[0]).not.toContain("agent");
		expect(s.offeredTools[0]).not.toContain("agent_send");
	}, 60_000);

	it("commits what a writer's patch brought when the lead's woken turn changed nothing itself", async () => {
		const { ensureChatWorktree } = await import("./device-workspace");
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
			GIT_CONFIG_NOSYSTEM: "1",
		};
		const lead = await ensureChatWorktree(repo, FAKE_TURN.session_id, env);
		// The runtime applied the writer's file (staged) after the lead's first turn ended.
		fs.writeFileSync(path.join(lead.directory, "parser.txt"), "parsed\n");
		git(lead.directory, "add", "-A");
		const branch = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
		const before = git(repo, "rev-parse", branch);
		const s = await scenario({
			history: [
				{
					kind: "dynamicToolCall",
					id: "c1",
					tool: "agent",
					input: "{}",
					output: "{}",
					status: "completed",
				},
			],
			model: [{ text: "The parser is written: parser.txt." }],
		});
		expect(await s.run()).toBe("completed");
		// The lead ran no tool of its own, yet the branch holds the writer's file.
		expect(git(repo, "rev-parse", branch)).not.toBe(before);
		expect(git(repo, "show", "--name-only", "--format=", branch)).toContain(
			"parser.txt",
		);
		expect(git(lead.directory, "status", "--porcelain")).toBe("");
		// The computer's own git identity authors it; the bot commits it, once in the message.
		expect(git(repo, "log", "-1", "--format=%an <%ae>|%cn", branch)).toBe(
			"Test <test@example.com>|ytimesy-agent[bot]",
		);
		expect(
			git(repo, "log", "-1", "--format=%B", branch).match(/Co-authored-by/g),
		).toHaveLength(1);
		const saved = s.edge.row.items as unknown as {
			id: string;
			changes?: { path: string }[];
		}[];
		expect(
			saved
				.find((item) => item.id.endsWith(":changes"))
				?.changes?.map((c) => c.path),
		).toEqual(["parser.txt"]);
	}, 60_000);

	it("commits what a writer's patch brought when the woken turn's own items name only the report (the helper call is in the chat's earlier turn)", async () => {
		const { ensureChatWorktree } = await import("./device-workspace");
		const { appliedWriterPatchBlock } = await import(
			"#/domain/writer-integration"
		);
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
			GIT_CONFIG_NOSYSTEM: "1",
		};
		const lead = await ensureChatWorktree(repo, FAKE_TURN.session_id, env);
		fs.writeFileSync(path.join(lead.directory, "parser.txt"), "parsed\n");
		git(lead.directory, "add", "-A");
		const branch = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
		const before = git(repo, "rev-parse", branch);
		const s = await scenario({
			prompt: appliedWriterPatchBlock({
				label: "w1",
				files: 1,
				added: 1,
				removed: 0,
				path: "/tmp/p.patch",
				base: "abc",
				ref: "refs/ytimesy/agents/w1",
			}),
			model: [{ text: "The parser is in." }],
		});
		expect(await s.run()).toBe("completed");
		expect(git(repo, "rev-parse", branch)).not.toBe(before);
		expect(git(repo, "show", "--name-only", "--format=", branch)).toContain(
			"parser.txt",
		);
		expect(git(lead.directory, "status", "--porcelain")).toBe("");
	}, 60_000);

	it("lets a local chat start a writer helper: its fork is a worktree on this computer", async () => {
		const { localWorkspaceDirectory } = await import(
			"./local-workspace-machines"
		);
		const CHILD = "77777777-7777-4777-8777-777777777777";
		const calls: { dep: string; args: unknown[] }[] = [];
		const LOCAL_MODEL = localRouteId("anthropic", MODEL);
		const s = await scenario({
			// A local chat's model is its local route (enqueueApiTurn's routeId).
			owner: { listedModelId: LOCAL_MODEL },
			model: [
				{
					tool: "agent",
					input: {
						role: "writer",
						title: "Write the parser",
						brief: "Add parser.txt with the word parsed.",
					},
				},
				{ text: "A helper is writing the parser." },
			],
			onPort: (op, args) => {
				if (op === "subagent") calls.push(args as never);
			},
			subagent: {
				openTask: (args) => {
					const input = args[0] as { modelId: string; title: string };
					return {
						id: CHILD,
						userId: FAKE_TURN.user_id,
						projectId: "p1",
						parentSessionId: FAKE_TURN.session_id,
						title: input.title,
						harness: "api",
						listedModelId: input.modelId,
						agentRole: null,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						items: [],
					};
				},
				start: () => ({ id: CHILD, machineId: null }),
				usageWindowsOpen: () => true,
			},
		});
		expect(await s.run()).toBe("completed");
		expect(dbCalls.stacks).toEqual([]);
		const deps = calls.map((call) => call.dep);
		// The edge opens and starts the helper; the fork is made here.
		expect(deps).toEqual(expect.arrayContaining(["openTask", "start"]));
		expect(deps).not.toContain("fork");
		// It runs on the lead's own (local) model: no cloud role model.
		const opened = calls.find((call) => call.dep === "openTask")?.args[0] as {
			modelId: string;
			placement: string;
		};
		expect(opened.modelId).toBe(LOCAL_MODEL);
		expect(opened.placement).toBe("fresh");
		const saved = calls.find((call) => call.dep === "saveProviderRef");
		const forkDirectory = localWorkspaceDirectory(saved?.args[1] as string);
		expect(forkDirectory).toBeTruthy();
		// A worktree of the chat's repository, beside the lead's.
		expect(
			execFileSync("git", ["rev-parse", "--git-common-dir"], {
				cwd: forkDirectory as string,
				encoding: "utf8",
			}).trim(),
		).toBe(path.join(repo, ".git"));
	}, 60_000);

	it("runs a local chat on Grok with this computer's xAI key, straight to api.x.ai", async () => {
		const s = await scenario({
			provider: "xai",
			modelId: "grok-4.7",
			model: [{ text: "Hello from Grok on this computer." }],
		});
		expect(await s.run()).toBe("completed");
		expect(s.modelCalls()).toBe(1);
		expect(new Set(s.modelKeys)).toEqual(new Set([KEY]));
		expect(JSON.stringify(s.edge.row.items)).toContain(
			"Hello from Grok on this computer.",
		);
		expect(dbCalls.stacks).toEqual([]);
	}, 60_000);

	it("runs a local chat on the user's ChatGPT plan with this computer's sign-in", async () => {
		const { fakeChatgptToken } = await import("./device-codex-fixtures");
		const access = fakeChatgptToken({ exp: Date.now() + 3_600_000 });
		const s = await scenario({
			provider: "codex",
			modelId: "gpt-6.1-sol",
			key: JSON.stringify({
				auth_mode: "chatgpt",
				tokens: {
					access_token: access,
					refresh_token: "refresh-1",
					account_id: "acct-1",
				},
			}),
			model: [{ text: "Hello from the ChatGPT plan on this computer." }],
		});
		expect(await s.run()).toBe("completed");
		expect(s.modelCalls()).toBe(1);
		// ChatGPT was reached with this computer's login, never through ytimesy.
		expect(new Set(s.modelKeys)).toEqual(new Set([access]));
		expect(s.requests.some((label) => label.startsWith("model/"))).toBe(false);
		expect(JSON.stringify(s.edge.row.items)).toContain(
			"Hello from the ChatGPT plan on this computer.",
		);
		expect(dbCalls.stacks).toEqual([]);
	}, 60_000);

	it("runs commands through the tmux stand-in on a computer without tmux (a Mac)", async () => {
		const s = await scenario({
			model: [
				{
					tool: "bash",
					input: { command: "echo shim > shim.txt && echo ran" },
				},
				{ text: "Done." },
			],
			env: {
				YTIMESY_FORCE_TMUX_SHIM: "1",
				HOME: base,
				YTIMESY_TMUX_DIR: path.join(base, "tmux"),
			},
		});
		expect(await s.run()).toBe("completed");
		expect(fs.readFileSync(path.join(worktree(), "shim.txt"), "utf8")).toBe(
			"shim\n",
		);
		expect(fs.existsSync(path.join(base, ".ytimesy", "bin", "tmux"))).toBe(
			true,
		);
		expect(JSON.stringify(s.edge.row.messages)).toContain("ran");
	}, 60_000);

	it("runs commands as on Windows: sessions fed by a relay, the runner reaching the stand-in through Python", async () => {
		const s = await scenario({
			model: [
				{
					tool: "bash",
					input: {
						command: "sleep 1 && echo relay > relay.txt && echo ran-relay",
					},
				},
				{ text: "Done." },
			],
			env: {
				YTIMESY_FORCE_TMUX_SHIM: "1",
				// What Git Bash gets on Windows (local-workspace-machines.ts).
				YTIMESY_TMUX_RELAY: "1",
				YTIMESY_TMUX_PY: path.join(base, ".ytimesy", "bin", "tmux"),
				HOME: base,
				YTIMESY_TMUX_DIR: path.join(base, "tmux"),
			},
		});
		expect(await s.run()).toBe("completed");
		expect(fs.readFileSync(path.join(worktree(), "relay.txt"), "utf8")).toBe(
			"relay\n",
		);
		expect(JSON.stringify(s.edge.row.messages)).toContain("ran-relay");
		// The session's input file, not a named pipe.
		const sessions = fs.readdirSync(path.join(base, "tmux", "ytimesy-api"));
		expect(sessions.some((name) => name.endsWith(".in"))).toBe(true);
		for (const name of sessions.filter((entry) => entry.endsWith(".in")))
			expect(
				fs.statSync(path.join(base, "tmux", "ytimesy-api", name)).isFIFO(),
			).toBe(false);
	}, 60_000);

	it("says so in the chat when this computer has no key for the provider", async () => {
		const s = await scenario({ model: [{ text: "never" }], key: null });
		expect(await s.run()).toBe("failed");
		expect(s.edge.row.state).toBe("failed");
		expect(JSON.stringify(s.edge.row.items)).toContain(
			"No Anthropic key on this computer",
		);
		expect(s.modelCalls()).toBe(0);
	});

	it("refuses a folder this computer did not pick", async () => {
		const s = await scenario({
			model: [{ tool: "bash", input: { command: "echo x > x" } }],
			allowed: () => false,
		});
		expect(await s.run()).toBe("failed");
		expect(JSON.stringify(s.edge.row.items)).toContain(
			"did not pick this chat's folder",
		);
		expect(fs.existsSync(worktree())).toBe(false);
	});

	it("stops when Stop is pressed while the model streams", async () => {
		const s = await scenario({
			model: [
				{ tool: "bash", input: { command: "echo hi > a.txt" } },
				{ text: "done" },
			],
			onModel: (n, edge) => {
				if (n === 1) edge.row.cancel_requested = true;
			},
		});
		await s.run();
		expect(s.edge.row.state).toBe("cancelled");
		expect(s.modelCalls()).toBe(1);
	});
});

describe("the device's identity", () => {
	it("claims only its own user's turns, and stops claiming once revoked", async () => {
		const s = await scenario({ model: [{ text: "ok" }] });
		// Another user's device turn is not this device's.
		s.edge.deviceQueue[0] = {
			...(s.edge.deviceQueue[0] as FakeRow),
			user_id: "someone-else",
		};
		expect(await s.client.claim()).toBeNull();
		s.edge.state.deviceRevoked = true;
		await expect(s.client.claim()).rejects.toThrow(
			/removed from your account, or local chats are off/,
		);
	});

	it("is refused when local chats are off for the user", async () => {
		const edge = await fakeEdge({ users: "*", deviceUsers: "" });
		const client = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		await expect(client.claim()).rejects.toThrow(
			/removed from your account, or local chats are off/,
		);
		// A box identity is not a device identity.
		const boxAsDevice = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		await expect(boxAsDevice.claim()).rejects.toThrow(/expired/);
	});

	it("the runner heartbeats and reports a refused device", async () => {
		const s = await scenario({ model: [{ text: "ok" }] });
		s.edge.state.deviceRevoked = true;
		const states: string[] = [];
		const rejected: unknown[] = [];
		const runner = startDeviceRunner({
			edgeUrl: "https://edge.test",
			identity: s.edge.deviceIdentity,
			logins: { apiKey: async () => KEY },
			allowed: () => true,
			fetch: s.fetchAll,
			pollMs: 1_000,
			onState: (state) => {
				states.push(state.status);
				if (state.rejected) rejected.push(state.rejected);
			},
		});
		await new Promise((resolve) => setTimeout(resolve, 300));
		await runner.stop();
		expect(states).toContain("refused");
		// The app unpairs itself on this (host.ts), once.
		expect(rejected.length).toBeGreaterThan(0);
		expect(s.edge.calls).toContain("device-register");
	});

	it("the runner reports what this computer offers, and again at once when it changes", async () => {
		const s = await scenario({ model: [{ text: "ok" }] });
		let offer = {
			providers: ["openai" as const],
			folders: [{ name: "app", path: "/Users/a/app" }],
		};
		const runner = startDeviceRunner({
			edgeUrl: "https://edge.test",
			identity: s.edge.deviceIdentity,
			logins: { apiKey: async () => KEY },
			allowed: () => true,
			fetch: s.fetchAll,
			pollMs: 1_000,
			capabilities: () => offer,
		});
		await expect
			.poll(() => s.edge.state.deviceOffered, { timeout: 3_000 })
			.toEqual(offer);
		offer = {
			providers: ["openai" as const],
			folders: [...offer.folders, { name: "site", path: "/Users/a/site" }],
		};
		runner.refresh();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await runner.stop();
		expect(s.edge.state.deviceOffered).toEqual(offer);
	});
});

describe("a send from the app's own window (local-first phase 2)", () => {
	const CHAT = FAKE_TURN.session_id;
	const TURN_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const MESSAGE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const ROUTE = localRouteId("anthropic", MODEL);

	/** A chat that already ran one claimed turn here (its copy is whole, its route known). */
	async function afterFirstTurn() {
		const s = await scenario({
			localStore: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "First." }, { text: "Second." }, { text: "Third." }],
		});
		expect(await s.run()).toBe("completed");
		const store = s.store as ChatStore;
		s.edge.state.startMessages = store
			.messages(CHAT)
			.map((entry) => entry.message);
		return { s, store };
	}
	const request = (text = "and now this") => ({
		sentBy: "person" as const,
		chatId: CHAT,
		text,
		modelId: ROUTE,
		clientTurnId: TURN_2,
		messageId: MESSAGE_2,
	});
	const pause = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));

	it("starts the model before the server answers, then runs once under the server's grant", async () => {
		const { s, store } = await afterFirstTurn();
		let open = () => {};
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const original = s.edge.ops.startDeviceSend as NonNullable<
			typeof s.edge.ops.startDeviceSend
		>;
		s.edge.ops.startDeviceSend = async (...args) => {
			await gate;
			return original(...args);
		};
		const done: Promise<unknown>[] = [];
		const answer = await s.sendLocal(request(), { done });
		expect(answer).toMatchObject({ started: true, turnId: TURN_2 });
		// The server has not answered, and the model has already been called.
		for (let wait = 0; wait < 100 && s.modelCalls() < 2; wait++)
			await pause(20);
		expect(s.modelCalls()).toBe(2);
		expect(s.edge.state.started).toEqual([]);
		// The local copy already holds the message.
		const mine = store
			.items(CHAT)
			.map((entry) => entry.item as { kind: string; id: string });
		expect(mine.some((item) => item.id === MESSAGE_2)).toBe(true);
		open();
		await Promise.all(done);
		// Registered with the id and message the computer chose; the turn is the
		// one row, completed, and nothing is left for the old claim path.
		expect(s.edge.state.started).toEqual([
			expect.objectContaining({
				turnId: TURN_2,
				messageId: MESSAGE_2,
				chatId: CHAT,
				text: "and now this",
			}),
		]);
		expect(s.edge.row).toMatchObject({ id: TURN_2, state: "completed" });
		expect(s.edge.deviceQueue).toEqual([]);
		expect(await s.client.claim()).toBeNull();
		expect(s.modelCalls()).toBe(2);
		// The model saw the saved history plus the request, as the server builds it.
		const messages = s.edge.row.messages as {
			role: string;
			content: unknown;
		}[];
		expect(
			messages.some((m) => m.role === "user" && m.content === "and now this"),
		).toBe(true);
		// Both copies agree, the computer-owned end time included.
		const served = (s.edge.row.items as unknown[]).map((item) => ({ item }));
		expect(compareChat(store, CHAT, served, { fromId: MESSAGE_2 }).ok).toBe(
			true,
		);
		const stamped = (
			s.edge.row.items as { id: string; timing?: { completedAt?: number } }[]
		).find((item) => item.id === MESSAGE_2);
		expect(stamped?.timing?.completedAt).toBeTypeOf("number");
	}, 60_000);

	it("cancels the turn and takes its copy back when the server refuses; the old claim path then runs the queued message once", async () => {
		const { s, store } = await afterFirstTurn();
		const before = {
			items: store.items(CHAT).length,
			messages: store.messages(CHAT).length,
		};
		s.edge.state.startVerdict = {
			code: "queued",
			message: "A turn is already running in this chat.",
		};
		const refused: LocalSendRefusal[] = [];
		const done: Promise<unknown>[] = [];
		await s.sendLocal(request(), {
			done,
			refused: (refusal) => refused.push(refusal),
		});
		for (let wait = 0; wait < 100 && !refused.length; wait++) await pause(20);
		expect(refused).toEqual([
			expect.objectContaining({ code: "queued", turnId: TURN_2 }),
		]);
		await Promise.all(done);
		// The server never held the message, so neither does the computer.
		expect(store.items(CHAT).length).toBe(before.items);
		expect(store.messages(CHAT).length).toBe(before.messages);
		expect(store.chats()[0]).toMatchObject({ state: "idle" });
		expect(store.turns().filter((turn) => turn.id === TURN_2)).toEqual([]);
		// The message the server queued reaches the old claim path: it runs once.
		const calls = s.modelCalls();
		s.edge.deviceQueue.push({
			...s.edge.row,
			id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
			state: "queued",
			executor: "device",
			device_id: FAKE_DEVICE,
			connection_id: null,
			connection_revision: localRevision("anthropic"),
			model_id: MODEL,
			messages: [
				...(s.edge.state.startMessages as never[]),
				{ role: "user", content: "and now this" },
			],
			items_from: MESSAGE_2,
			items: [
				{ kind: "userMessage", id: MESSAGE_2, text: "and now this" },
			] as never,
		});
		expect(await s.run()).toBe("completed");
		expect(s.edge.deviceQueue).toEqual([]);
		expect(await s.client.claim()).toBeNull();
		expect(s.modelCalls()).toBeGreaterThan(calls);
		const mine = store
			.items(CHAT)
			.filter((entry) => (entry.item as { id: string }).id === MESSAGE_2);
		expect(mine).toHaveLength(1);
	}, 60_000);

	it("with the server unreachable it retries for the bound, then cancels and shows why", async () => {
		const { s, store } = await afterFirstTurn();
		const before = store.items(CHAT).length;
		s.edge.ops.startDeviceSend = async () => {
			throw new Error("offline");
		};
		const refused: LocalSendRefusal[] = [];
		const done: Promise<unknown>[] = [];
		await s.sendLocal(request(), {
			done,
			grantWaitMs: 150,
			retryMs: 20,
			refused: (refusal) => refused.push(refusal),
		});
		for (let wait = 0; wait < 200 && !refused.length; wait++) await pause(20);
		expect(refused).toEqual([expect.objectContaining({ code: "offline" })]);
		await Promise.all(done);
		expect(store.items(CHAT).length).toBe(before);
		expect(s.edge.row.id).not.toBe(TURN_2);
	}, 60_000);

	it("with an outbox the unreachable server does not cancel the turn: it finishes here and registers when the server returns", async () => {
		const { s, store } = await afterFirstTurn();
		let reachable = false;
		const original = s.edge.ops.startDeviceSend as NonNullable<
			typeof s.edge.ops.startDeviceSend
		>;
		s.edge.ops.startDeviceSend = async (...args) => {
			if (!reachable) throw new Error("offline");
			return original(...args);
		};
		const refused: LocalSendRefusal[] = [];
		const done: Promise<unknown>[] = [];
		await s.sendLocal(request(), {
			done,
			outbox: true,
			grantWaitMs: 100,
			retryMs: 10,
			refused: (refusal) => refused.push(refusal),
		});
		// Well past the old bound: the turn is not cancelled and the message is kept.
		await pause(400);
		expect(refused).toEqual([]);
		expect(s.edge.state.started).toEqual([]);
		expect(store.outboxList()).toEqual([
			expect.objectContaining({
				turnId: TURN_2,
				messageId: MESSAGE_2,
				text: "and now this",
			}),
		]);
		expect(
			store
				.items(CHAT)
				.some((entry) => (entry.item as { id: string }).id === MESSAGE_2),
		).toBe(true);
		reachable = true;
		await Promise.all(done);
		expect(s.edge.state.started).toEqual([
			expect.objectContaining({
				turnId: TURN_2,
				messageId: MESSAGE_2,
				text: "and now this",
			}),
		]);
		expect(s.edge.row).toMatchObject({ id: TURN_2, state: "completed" });
		expect(store.outboxList()).toEqual([]);
	}, 60_000);

	it("a definite refusal after the server returns rolls the turn back and clears the outbox", async () => {
		const { s, store } = await afterFirstTurn();
		const before = store.items(CHAT).length;
		let reachable = false;
		s.edge.ops.startDeviceSend = async () => {
			if (!reachable) throw new Error("offline");
			return { ok: false, code: "refused", message: "no" } as never;
		};
		const refused: LocalSendRefusal[] = [];
		const done: Promise<unknown>[] = [];
		await s.sendLocal(request(), {
			done,
			outbox: true,
			retryMs: 10,
			refused: (refusal) => refused.push(refusal),
		});
		await pause(100);
		reachable = true;
		for (let wait = 0; wait < 200 && !refused.length; wait++) await pause(20);
		expect(refused).toEqual([expect.objectContaining({ code: "refused" })]);
		await Promise.all(done);
		expect(store.outboxList()).toEqual([]);
		expect(store.items(CHAT).length).toBe(before);
	}, 60_000);

	it("registers what a restart left in the outbox and clears it (the server's requeue gives the turn back)", async () => {
		const { s, store } = await afterFirstTurn();
		// A turn this process no longer runs: its rows are in the store, its send unregistered.
		store.receiveTurn({
			chatId: CHAT,
			turnId: TURN_2,
			epoch: "an-older-launch",
			fromId: MESSAGE_2,
			items: [
				{ kind: "userMessage", id: MESSAGE_2, text: "and now this" } as never,
			],
			messages: [
				...store.messages(CHAT).map((entry) => entry.message),
				{ role: "user", content: "and now this" },
			],
			messagesFrom: store.messages(CHAT).length,
		});
		store.outboxPut({
			chatId: CHAT,
			turnId: TURN_2,
			leaseId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
			messageId: MESSAGE_2,
			startedAt: 1_000,
			text: "and now this",
			modelId: ROUTE,
		});
		const first = await s.resumeOutbox({ live: new Set() });
		expect(first).toMatchObject({ registered: 1 });
		expect(s.edge.state.started).toEqual([
			expect.objectContaining({ turnId: TURN_2, messageId: MESSAGE_2 }),
		]);
		expect(store.outboxList()).toEqual([]);
		// The message stays in the local copy (the server's requeue gives the same
		// turn back to this computer, which writes it again from the same item id).
		expect(
			store
				.items(CHAT)
				.filter((entry) => (entry.item as { id: string }).id === MESSAGE_2),
		).toHaveLength(1);
		// A turn this process is running is never touched.
		store.outboxPut({
			chatId: CHAT,
			turnId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
			leaseId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
			messageId: "99999999-9999-4999-8999-999999999999",
			startedAt: 1_000,
			text: "live",
			modelId: ROUTE,
		});
		expect(
			await s.resumeOutbox({
				live: new Set(["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"]),
			}),
		).toMatchObject({ registered: 0 });
		expect(store.outboxList()).toHaveLength(1);
	}, 60_000);

	it("keeps the outbox entry when a restart finds the server still unreachable", async () => {
		const { s, store } = await afterFirstTurn();
		s.edge.ops.startDeviceSend = async () => {
			throw new Error("offline");
		};
		store.outboxPut({
			chatId: CHAT,
			turnId: TURN_2,
			leaseId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
			messageId: MESSAGE_2,
			startedAt: 1_000,
			text: "and now this",
			modelId: ROUTE,
		});
		expect(await s.resumeOutbox({ live: new Set() })).toMatchObject({
			registered: 0,
			waiting: 1,
		});
		expect(store.outboxList()).toHaveLength(1);
	}, 60_000);

	it("starts a send with attachments here: the files land on this computer, the model is told, the server gets only the text", async () => {
		const { s, store } = await afterFirstTurn();
		const dir = path.join(base, "attachments");
		const done: Promise<unknown>[] = [];
		const base64 = Buffer.from("ATTACHED-FILE-BYTES").toString("base64");
		const answer = await s.sendLocal(
			{
				...request("look at this"),
				attachments: [{ name: "notes.txt", mediaType: "text/plain", base64 }],
			},
			{ done, attachmentDirectory: dir },
		);
		expect(answer).toMatchObject({ started: true });
		await Promise.all(done);
		const [folder] = fs.readdirSync(dir);
		expect(
			fs.readFileSync(path.join(dir, folder as string, "notes.txt"), "utf8"),
		).toBe("ATTACHED-FILE-BYTES");
		const mine = store
			.items(CHAT)
			.map(
				(entry) =>
					entry.item as {
						kind: string;
						id: string;
						attachments?: { name: string; size: number }[];
					},
			)
			.find((item) => item.id === MESSAGE_2);
		expect(mine?.attachments).toEqual([
			expect.objectContaining({
				name: "notes.txt",
				size: 19,
				mediaType: "text/plain",
			}),
		]);
		const sent = s.edge.row.messages as { role: string; content: unknown }[];
		expect(
			sent.some(
				(m) =>
					m.role === "user" &&
					typeof m.content === "string" &&
					m.content.startsWith("look at this") &&
					m.content.includes("notes.txt"),
			),
		).toBe(true);
		// The server's registration carries the text only, never the file.
		expect(JSON.stringify(s.edge.state.started)).not.toContain(base64);
		expect(s.edge.state.started).toEqual([
			expect.objectContaining({ messageId: MESSAGE_2, text: "look at this" }),
		]);
	}, 60_000);

	it("declines what the computer cannot build the way the server does, so the page sends it the old way", async () => {
		const { s } = await afterFirstTurn();
		const decline = async (patch: object) =>
			s.sendLocal({ ...request(), ...patch });
		// A project setup request has its own start.
		expect(await decline({ text: ENVIRONMENT_SETUP_PROMPT })).toEqual({
			started: false,
			reason: "setup-prompt",
		});
		// A chat this computer has no copy of.
		expect(
			await decline({ chatId: "99999999-9999-4999-8999-999999999999" }),
		).toEqual({ started: false, reason: "no-local-copy" });
		// Another model than the last turn ran on: the server rebuilds the history.
		expect(
			await decline({ modelId: localRouteId("anthropic", "claude-other-1") }),
		).toEqual({ started: false, reason: "route-changed" });
		// Claude Code runs its own CLI.
		expect(
			await decline({ modelId: localRouteId("claude-code", "sonnet") }),
		).toEqual({ started: false, reason: "claude-code" });
		// Not a local route at all, and an empty message.
		expect(await decline({ modelId: "gpt-6.1-sol" })).toEqual({
			started: false,
			reason: "not-a-local-route",
		});
		expect(await decline({ text: "   " })).toEqual({
			started: false,
			reason: "empty",
		});
		expect(s.edge.state.started).toEqual([]);
	}, 60_000);

	it("starts the model without the server's round trips: first request to the model on a fast and a very slow connection (harness measure)", async () => {
		const rows: { rtt: number; before: number; after: number }[] = [];
		// A slow connection far above a busy machine's noise (131 ms seen), so one
		// round trip inside the path cannot be mistaken for it.
		for (const rtt of [0, 600]) {
			// Today's path: the page's server send, then the claim, history and the
			// reads the turn makes, each a round trip to the edge.
			const old = await scenario({
				localStore: true,
				owner: { listedModelId: ROUTE },
				model: [{ text: "A." }],
			});
			old.net.rtt = rtt;
			const t0 = Date.now();
			await pause(rtt);
			await old.run();
			const before = (old.modelAt[0] as number) - t0;
			// A send from the window: the same turn on a chat whose copy is whole.
			// One timing is noisy on a busy machine (a GC pause or a starved timer
			// adds 100+ ms on either side of the comparison, measured), but a round
			// trip inside the path adds to every send: keep the fastest of a few.
			const samples: number[] = [];
			for (let sample = 0; sample < 3; sample++) {
				const { s } = await afterFirstTurn();
				s.net.rtt = rtt;
				const t1 = Date.now();
				const done: Promise<unknown>[] = [];
				await s.sendLocal(request(), { done });
				for (let wait = 0; wait < 400 && s.modelAt.length < 2; wait++)
					await pause(5);
				samples.push((s.modelAt[1] as number) - t1);
				await Promise.all(done);
			}
			const after = Math.min(...samples);
			rows.push({ rtt, before, after });
		}
		if (process.env.YTIMESY_MEASURE_FIRST_WORD)
			console.log(`FIRSTWORD ${JSON.stringify(rows)}`);
		const slow = rows.at(-1) as (typeof rows)[number];
		const loop = rows[0] as (typeof rows)[number];
		// Independent of the round trip: a single one would add 600 ms.
		expect(slow.after - loop.after).toBeLessThan(300);
		expect(slow.after).toBeLessThan(slow.before);
	}, 120_000);
});

describe("a chat whose content stays on this computer (local-first phase 3)", () => {
	const CHAT = FAKE_TURN.session_id;
	const TURN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const MESSAGE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const PROJECT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
	const ROUTE = localRouteId("anthropic", MODEL);
	const SECRET = "CANARY-PROMPT-do-not-leak-7731";
	const pause = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));
	const newChatRequest = () => ({
		sentBy: "person" as const,
		chatId: CHAT,
		text: SECRET,
		modelId: ROUTE,
		clientTurnId: TURN,
		messageId: MESSAGE,
		newChat: { projectId: PROJECT, folder: repo },
	});

	it("opens a new chat: the server hears only ids, an opaque folder and the state; the computer keeps everything", async () => {
		const s = await scenario({
			localStore: true,
			contentFree: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "Hello from the model." }],
		});
		const done: Promise<unknown>[] = [];
		const result = await s.sendLocal(newChatRequest(), { done });
		expect(result).toMatchObject({ started: true, turnId: TURN });
		await Promise.all(done);

		// The registration carried no text and no path.
		const [registered] = s.edge.state.started;
		expect(registered).toMatchObject({
			turnId: TURN,
			chatId: CHAT,
			contentFree: true,
			newChat: { projectId: PROJECT },
		});
		expect(registered).not.toHaveProperty("text");
		expect(registered?.newChat?.folderId).toMatch(/^folder:[0-9a-f]{24}$/);
		expect(JSON.stringify(registered)).not.toContain(SECRET);
		expect(JSON.stringify(registered)).not.toContain(repo);

		// The server's writes were state only: no checkpoint, no progress, a
		// finalize with no items.
		expect(s.edge.calls).not.toContain("checkpoint");
		expect(s.edge.calls).not.toContain("progress");
		expect(s.edge.calls).not.toContain("history");
		expect(s.edge.state.written).toEqual([{ path: "finalize", items: 0 }]);
		expect(s.edge.row).toMatchObject({ id: TURN, state: "completed" });
		expect(JSON.stringify(s.edge.row.items)).not.toContain(SECRET);
		expect(JSON.stringify(s.edge.row.messages)).not.toContain(SECRET);

		// The model got the message, and the local store holds the chat.
		expect(s.modelCalls()).toBe(1);
		const store = s.store as ChatStore;
		const items = store
			.items(CHAT)
			.map((entry) => entry.item as { text?: string });
		expect(items.some((item) => item.text === SECRET)).toBe(true);
		expect(items.some((item) => item.text === "Hello from the model.")).toBe(
			true,
		);
	}, 60_000);

	it("a key typed in a message of a chat that stays on this computer sends like any message: it stays here, the server hears no text", async () => {
		const KEY = "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";
		const s = await scenario({
			localStore: true,
			contentFree: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "Got it." }],
		});
		const done: Promise<unknown>[] = [];
		const result = await s.sendLocal(
			{ ...newChatRequest(), text: `use ${KEY} please` },
			{ done },
		);
		expect(result).toMatchObject({ started: true, turnId: TURN });
		await Promise.all(done);
		const [registered] = s.edge.state.started;
		expect(JSON.stringify(registered)).not.toContain("sk-proj");
		expect(registered).not.toHaveProperty("text");
		expect(JSON.stringify(s.edge.row)).not.toContain("sk-proj");
		// Kept as typed in this computer's own copy; no masking.
		const items = (s.store as ChatStore)
			.items(CHAT)
			.map((entry) => entry.item as { text?: string });
		expect(items.some((item) => item.text === `use ${KEY} please`)).toBe(true);
		expect(s.edge.row).toMatchObject({ id: TURN, state: "completed" });
	}, 60_000);

	it("does not offer the agent tools in a chat whose content stays on this computer (the edge serves no helper port there)", async () => {
		const s = await scenario({
			localStore: true,
			contentFree: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "Done." }],
		});
		const done: Promise<unknown>[] = [];
		await s.sendLocal(newChatRequest(), { done });
		await Promise.all(done);
		expect(s.offeredTools[0]).toContain("bash");
		expect(s.offeredTools[0]).not.toContain("agent");
		expect(s.offeredTools[0]).not.toContain("agent_send");
	}, 60_000);

	it("a chat the server says is stored in its account keeps the send with its text", async () => {
		const s = await scenario({
			localStore: true,
			contentFree: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "Fine." }],
		});
		const original = s.edge.ops.startDeviceSend as NonNullable<
			typeof s.edge.ops.startDeviceSend
		>;
		s.edge.ops.startDeviceSend = async (user, device, request) =>
			request.contentFree
				? {
						ok: false,
						code: "account-chat",
						message: "This chat is stored in your account.",
					}
				: original(user, device, request);
		const done: Promise<unknown>[] = [];
		await s.sendLocal(newChatRequest(), { done });
		await Promise.all(done);
		expect(s.edge.state.started).toEqual([
			expect.objectContaining({ turnId: TURN, text: SECRET }),
		]);
		expect(s.edge.state.started[0]).not.toHaveProperty("contentFree");
	}, 60_000);

	it("a refusal cancels the turn and rolls the local copy back (the server never opened the chat)", async () => {
		const s = await scenario({
			localStore: true,
			contentFree: true,
			owner: { listedModelId: ROUTE },
			model: [{ text: "Never shown." }],
		});
		s.edge.state.startVerdict = { code: "not-here", message: "No." };
		const refused: LocalSendRefusal[] = [];
		const done: Promise<unknown>[] = [];
		await s.sendLocal(newChatRequest(), {
			done,
			refused: (refusal) => refused.push(refusal),
		});
		for (let wait = 0; wait < 100 && !refused.length; wait++) await pause(20);
		await Promise.all(done);
		expect(refused).toEqual([expect.objectContaining({ code: "not-here" })]);
		expect((s.store as ChatStore).items(CHAT)).toEqual([]);
	}, 60_000);
});
