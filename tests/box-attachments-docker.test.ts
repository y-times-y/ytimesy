import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

/**
 * Attached files on a turn box, against a real Linux machine (a privileged
 * Ubuntu container: the rehearsal VM image, scripts/rehearsal/vm.ts) instead
 * of a scratch shell:
 *
 * - the box runs the real `runApiTurn` through `runTurnRunnerBox` with a
 *   clean environment, and reaches the VM only as the scoped identity's
 *   Linux user (`docker exec -u ubuntu`), as a real box does;
 * - the edge (the real routes over the fake edge's in-memory turn table)
 *   serves `writeAttachmentsToVm` with the real port handler, the real
 *   `materializeMessageAttachments` and the real R2 storage adapter, whose
 *   credentials exist only while the edge handles a request (an
 *   AsyncLocalStorage scope: the box never sees them, not even by reading
 *   process.env), over an in-memory bucket;
 * - the files are stored by the real send-path code (storeMessageAttachments);
 * - a read-only helper reads through the real readerWorkspaceMachines
 *   (ytimesy-reader, its own network namespace) with the real `read` tool.
 *
 * Faked: the database (agentSessionMetadataForOwner answers for the turn's own
 * chat only; everything else throws), `vm/ensure` (answers the container and
 * a scoped grant for `ubuntu`), the model (scripted: it calls the tool the
 * attachment note names on each path it lists), and for Claude Code the
 * runner box and its `claude` process (as box-claude-turn-e2e.test.ts).
 *
 * Needs Docker; off unless YTIMESY_BOX_DOCKER_E2E=1:
 *   YTIMESY_BOX_DOCKER_E2E=1 pnpm vitest run tests/box-attachments-docker.test.ts
 */
const enabled =
	process.env.YTIMESY_BOX_DOCKER_E2E === "1" &&
	spawnSync("docker", ["info"], { timeout: 10_000 }).status === 0;

const hoisted = vi.hoisted(() => ({
	dbStacks: [] as string[],
	metadata: null as null | Record<string, unknown>,
}));
vi.mock("../src/server/adapters/database", () => ({
	database: () => {
		const error = new Error("No database here.");
		hoisted.dbStacks.push(error.stack ?? "");
		throw error;
	},
	withDatabaseScope: async (_: unknown, run: () => unknown) => run(),
}));
vi.mock("../src/server/adapters/agent-sessions", async (original) => ({
	...(await original<object>()),
	// The edge's read of the turn's own chat (its VM), as the SQL would answer it.
	agentSessionMetadataForOwner: async (userId: string, sessionId: string) =>
		hoisted.metadata &&
		hoisted.metadata.userId === userId &&
		hoisted.metadata.id === sessionId
			? hoisted.metadata
			: null,
}));

import { ensureVmImage, RehearsalVms } from "../scripts/rehearsal/vm";
import type { McpCallResult } from "../src/domain/claude-code-mcp";
import { claudeCodeTurnRevision } from "../src/domain/claude-code-route";
import {
	type MessageAttachment,
	withAttachmentNote,
} from "../src/domain/message-attachment";
import { edgeSocketMessage } from "../src/domain/turn-box-protocol";
import {
	isTunnelFrameText,
	isTunnelTurnPath,
} from "../src/domain/turn-box-tunnel";
import type { VmEnsureResponse } from "../src/domain/turn-box-vm-protocol";
import { turnBoxPort } from "../src/server/adapters/turn-box-port-handlers";
import type { GuestExec } from "../src/server/claude-box-tools/identity-machines";
import {
	type ClaudeCallBoxSide,
	type ClaudeCallHold,
	isClaudeRelayBoxMessage,
	pumpClaudeCalls,
	recordClaudeBoxMessage,
	relayClaudeCall,
	relayedClaudeTools,
} from "../src/server/edge/claude-relay";
import { fakeEdge } from "../src/server/edge/turn-box-fake-edge";
import { routeTurnBoxEdge } from "../src/server/edge/turn-box-routes";
import { createTunnelServer } from "../src/server/edge/turn-box-tunnel";
import { runTurnRunnerBox } from "../src/server/jobs/box-runner";
import {
	type BoxSocket,
	TurnBoxEdgeClient,
} from "../src/server/jobs/turn-box-client";
import { boxWorkspaceMachines } from "../src/server/jobs/turn-box-vm-machines";
import { leanShapeTools } from "../src/server/services/lean-tools";
import {
	materializeMessageAttachments,
	storeMessageAttachments,
} from "../src/server/services/message-attachments";
import { readerWorkspaceMachines } from "../src/server/services/reader-workspace-machines";
import type { WorkspaceMachines } from "../src/server/services/workspace-machines";

const VM = `attach-verify-${randomBytes(3).toString("hex")}`;
const REPO = "/home/ubuntu/repo";

// ---- the edge's secrets, visible only inside an edge request -------------
const EDGE_SECRETS = {
	R2_ACCOUNT_ID: randomBytes(16).toString("hex"),
	R2_ACCESS_KEY_ID: `AKIDATTACH${randomBytes(8).toString("hex")}`,
	R2_SECRET_ACCESS_KEY: `r2secret-${randomBytes(16).toString("hex")}`,
	R2_CHECKPOINT_BUCKET: "ytimesy-attach-verify",
	TOKEN_VAULT_KEY: randomBytes(32).toString("base64"),
	BETTER_AUTH_SECRET: `auth-${randomBytes(24).toString("hex")}`,
} as const;
const SENTINELS = [
	EDGE_SECRETS.R2_ACCESS_KEY_ID,
	EDGE_SECRETS.R2_SECRET_ACCESS_KEY,
	EDGE_SECRETS.TOKEN_VAULT_KEY,
	EDGE_SECRETS.BETTER_AUTH_SECRET,
];
const edgeScope = new AsyncLocalStorage<true>();
const inEdge = () => edgeScope.getStore() === true;
/** Secret-shaped variables the box side read (any value, even undefined). */
const boxSecretReads: string[] = [];
const SECRET_NAME =
	/DATABASE|_API_KEY|FREESTYLE|TOKEN_VAULT|PRIVATE_KEY|_SECRET|R2_|SUPABASE_STORAGE|EVALUATION_CHECKPOINT/i;
const realEnv = process.env;
const scopedEnv = new Proxy(realEnv, {
	get(target, key) {
		if (typeof key === "string") {
			if (inEdge() && key in EDGE_SECRETS)
				return EDGE_SECRETS[key as keyof typeof EDGE_SECRETS];
			if (!inEdge() && SECRET_NAME.test(key)) boxSecretReads.push(key);
		}
		return target[key as string];
	},
	has(target, key) {
		if (typeof key === "string" && inEdge() && key in EDGE_SECRETS) return true;
		return key in target;
	},
	getOwnPropertyDescriptor(target, key) {
		if (typeof key === "string" && inEdge() && key in EDGE_SECRETS)
			return {
				value: EDGE_SECRETS[key as keyof typeof EDGE_SECRETS],
				writable: true,
				enumerable: true,
				configurable: true,
			};
		return Reflect.getOwnPropertyDescriptor(target, key);
	},
});

// ---- the bucket (R2's S3 API, in memory) and who reached it ---------------
const bucket = new Map<string, string>();
const storageCalls: { method: string; key: string; fromEdge: boolean }[] = [];
const realFetch = globalThis.fetch;
const storageFetch = (async (target: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(target instanceof Request ? target.url : String(target));
	if (!url.hostname.endsWith(".r2.cloudflarestorage.com"))
		return realFetch(target, init);
	const method = init?.method ?? "GET";
	const key = decodeURIComponent(url.pathname);
	storageCalls.push({ method, key, fromEdge: inEdge() });
	if (method === "PUT") {
		bucket.set(key, await new Response(init?.body).text());
		return new Response("", { status: 200 });
	}
	if (method === "GET") {
		const value = bucket.get(key);
		return value === undefined
			? new Response("missing", { status: 404 })
			: new Response(value);
	}
	return new Response("", { status: 200 });
}) as typeof fetch;

// ---- the VM ----------------------------------------------------------------
const vms = new RehearsalVms(VM);
/** The edge's machines (the account key's exec user, as on the live VM). */
const plainEdgeMachines: WorkspaceMachines = vms.machines();
/** A umask for the edge's commands (a stricter machine than the image's 022). */
let edgeUmask: string | null = null;
const edgeMachines: WorkspaceMachines = {
	...plainEdgeMachines,
	exec: (vm, command, timeoutMs) =>
		plainEdgeMachines.exec(
			vm,
			edgeUmask ? `umask ${edgeUmask}; ${command}` : command,
			timeoutMs,
		),
};
const root = (script: string) =>
	execFileSync("docker", ["exec", "-i", "-u", "0", VM, "bash", "-s"], {
		input: script,
		encoding: "utf8",
	});
/** The box's guest exec: the scoped identity's Linux user only. */
const guest =
	(grant: { linuxUser: string }): GuestExec =>
	async (options) => {
		const ran = spawnSync(
			"docker",
			[
				"exec",
				"-i",
				"-u",
				grant.linuxUser,
				"-w",
				REPO,
				"-e",
				`HOME=/home/${grant.linuxUser}`,
				VM,
				"bash",
				"-c",
				options.command,
			],
			{
				...(options.stdin
					? { input: Buffer.from(options.stdin, "base64") }
					: { input: "" }),
				encoding: "utf8",
				timeout: options.timeoutMs ?? 120_000,
				maxBuffer: 64 * 1024 * 1024,
			},
		);
		return {
			stdout: ran.stdout ?? "",
			stderr: ran.stderr ?? "",
			statusCode: ran.status ?? 1,
		};
	};
const vmEdge = {
	ensure: async (): Promise<VmEnsureResponse> => ({
		vm: VM,
		grant: { token: "scoped-token", linuxUser: "ubuntu", redactOnVm: false },
	}),
	pause: async () => "skipped" as const,
	op: async () => ({}),
	release: async () => undefined,
	// An existing chat: no new-chat plan is asked for.
	plan: async () => {
		throw new Error("not a new chat");
	},
};

/** A real PNG of w x h pixels in one colour (distinct bytes per call). */
function png(w: number, h: number, rgb: [number, number, number]) {
	const chunk = (type: string, data: Buffer) => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(w, 0);
	header.writeUInt32BE(h, 4);
	header[8] = 8;
	header[9] = 2;
	const row = Buffer.concat([
		Buffer.from([0]),
		...Array.from({ length: w }, () => Buffer.from(rgb)),
	]);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(Buffer.concat(Array(h).fill(row)))),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const NOTE_TOOL =
	/Look at each attached image with (\S+) \(pass the absolute path\)/;
const NOTE_PATH = /^- (\/tmp\/ytimesy-attachments\/.+?) \(image\//gm;
/** The image tool and paths the latest attachment note names. */
function noteOf(texts: readonly string[]) {
	const note = [...texts].reverse().find((text) => NOTE_TOOL.test(text));
	if (!note) return null;
	return {
		tool: NOTE_TOOL.exec(note)?.[1] as string,
		paths: [...note.matchAll(NOTE_PATH)].map((match) => match[1] as string),
	};
}

const CHAT = {
	id: "11111111-1111-4111-8111-111111111111",
	userId: "user-1",
};
function owner(harness: string) {
	return {
		id: CHAT.id,
		userId: CHAT.userId,
		projectId: "p1",
		workspaceId: "w1",
		harness,
		providerRef: VM,
		parentSessionId: null,
		title: "t",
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
	};
}

/** The person's send: the files stored by the real send path, the note on the text. */
async function send(text: string, files: { name: string; bytes: Buffer }[]) {
	const stored = await edgeScope.run(true, () =>
		storeMessageAttachments(
			CHAT.userId,
			CHAT.id,
			files.map((file) => ({
				name: file.name,
				mediaType: "image/png",
				base64: file.bytes.toString("base64"),
			})),
		),
	);
	return {
		attachments: stored,
		content: withAttachmentNote(text, stored as MessageAttachment[]),
	};
}

type Ports = Record<string, (args: never, turn: never) => unknown>;
/** Ports every scenario answers the same; writeAttachmentsToVm is the real handler. */
function commonPorts(
	ports: Ports,
	ownerRow: ReturnType<typeof owner>,
	wire: { portOps: string[] },
) {
	const defaults: Record<string, unknown> = {
		sessionAncestors: [],
		importedSessions: [],
		lifecycleContinuations: [],
		pluginSkillIndex: [],
		otherRunningTurnOnMachine: false,
		isDevEvalUser: false,
		peerInboxRead: [],
		projectSecretNames: { names: [] },
		sessionMetadata: ownerRow,
		commitTurn: { publish: false },
		mcpListing: { catalog: [], purposes: {}, unavailable: [] },
		modelConnection: {
			id: "c1",
			provider: "compatible",
			label: "x",
			baseUrl: "https://llm.test/v1",
			models: [{ id: "m1", label: "m1" }],
			revision: "rev-1",
		},
	};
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
		"writeSecretsToVm",
		"ensureCodePoint",
	])
		ports[op] = async () => {
			wire.portOps.push(op);
			return defaults[op] ?? null;
		};
	// The real edge handler, with the edge's machines and storage credentials.
	ports.writeAttachmentsToVm = ((args: never, turn: never) => {
		wire.portOps.push("writeAttachmentsToVm");
		return edgeScope.run(true, async () => {
			const answer = await turnBoxPort(
				turn,
				"writeAttachmentsToVm" as never,
				args,
				{ machines: () => edgeMachines },
			);
			if (!answer.served) throw new Error("not served");
			return answer.result;
		});
	}) as never;
}

/** Everything the box and the edge sent each other, for the secrets scan. */
const wireText: string[] = [];
function wiredFetch(edge: Awaited<ReturnType<typeof fakeEdge>>) {
	return (async (target: RequestInfo | URL, init?: RequestInit) => {
		let next = init;
		if (typeof next?.body === "string") {
			wireText.push(next.body);
			const headers = new Headers(next.headers);
			headers.set(
				"content-length",
				String(new TextEncoder().encode(next.body).length),
			);
			next = { ...next, headers };
		}
		const answer = await edge.fetchEdge(target, next);
		wireText.push(await answer.clone().text());
		return answer;
	}) as typeof fetch;
}

const CLEAN_ENV = {
	YTIMESY_EDGE_URL: "https://edge.test",
	YTIMESY_BOX_IDENTITY: "ytbi1.x.y",
	YTIMESY_MODEL_EXECUTION_TARGET: "durable-object",
	TURN_BOX_EDGE_PUBLIC_KEY: "public",
	PATH: "/usr/bin",
	HOME: "/home/box",
};

const warnings: string[] = [];
beforeEach(() => {
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
		warnings.push(
			args
				.map((arg) =>
					typeof arg === "string" ? arg : inspect(arg, { depth: 4 }),
				)
				.join(" ")
				.slice(0, 1500),
		);
	});
});

// ---- an API-key thread -------------------------------------------------------
type Step = { text: string } | { tool: string; input: Record<string, unknown> };
const sse = (step: Step, id: string) => {
	const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
		`data: ${JSON.stringify({
			id: "c",
			object: "chat.completion.chunk",
			created: 1,
			model: "m1",
			choices: [{ index: 0, delta, finish_reason: finish }],
			...(usage ? { usage } : {}),
		})}\n\n`;
	const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
	const body =
		"text" in step
			? chunk({ role: "assistant", content: step.text }, null) +
				chunk({}, "stop", usage)
			: chunk(
					{
						role: "assistant",
						content: null,
						tool_calls: [
							{
								index: 0,
								id,
								type: "function",
								function: {
									name: step.tool,
									arguments: JSON.stringify(step.input),
								},
							},
						],
					},
					null,
				) + chunk({}, "tool_calls", usage);
	return new Response(`${body}data: [DONE]\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
};

type Turn = { text: string; files: { name: string; bytes: Buffer }[] };
/**
 * API-key turns of one chat, each on a fresh box (another box may take the
 * next one): the model calls the note's image tool on every listed path,
 * then answers. Returns what each call gave back.
 */
async function apiKeyChat(turns: Turn[]) {
	const results: {
		tool: string;
		path: string;
		offered: boolean;
		/** The request after the call carries the file's exact base64. */
		bytesMatch: boolean;
		/** The tool result as the next request carries it (cut). */
		result: string;
	}[] = [];
	const offered: string[][] = [];
	const portOps: string[] = [];
	const messages: unknown[] = [];
	const items: unknown[] = [];
	const states: string[] = [];
	const expected = new Map<string, string>();
	let lastAttachments: unknown[] = [];
	for (const [index, turn] of turns.entries()) {
		const sent = await send(turn.text, turn.files);
		lastAttachments = sent.attachments;
		for (const [i, file] of turn.files.entries())
			expected.set(
				`/tmp/ytimesy-attachments/${sent.attachments[i]?.id}/${sent.attachments[i]?.name}`,
				file.bytes.toString("base64"),
			);
		const edge = await fakeEdge();
		messages.push({ role: "user", content: sent.content });
		const itemId = `m${index + 1}`;
		items.push({
			kind: "userMessage",
			id: itemId,
			text: turn.text,
			attachments: sent.attachments,
		});
		edge.row.messages = [...messages] as never;
		// A box gets the turn's own items, starting with its request.
		edge.row.items = [items.at(-1)] as never;
		edge.row.items_from = itemId;
		edge.row.connection_id = "c1";
		edge.row.model_id = "m1";
		edge.queue.push({ ...edge.row });
		commonPorts(edge.state.ports as Ports, owner("api"), { portOps });
		let pending: { tool: string; path: string } | null = null;
		const asked = new Set<string>();
		(edge.deps as { upstream: unknown }).upstream = async (
			target: unknown,
			init?: RequestInit,
		) => {
			const body =
				target instanceof Request
					? await target.clone().text()
					: await new Response(init?.body).text();
			const request = JSON.parse(body) as {
				messages: { role: string; content: unknown }[];
				tools?: { function: { name: string } }[];
			};
			const names = (request.tools ?? []).map((tool) => tool.function.name);
			if (!offered[index]) offered[index] = names;
			if (pending) {
				const base64 = expected.get(pending.path) ?? "";
				const after = JSON.stringify(request.messages.slice(-3));
				results.push({
					...pending,
					offered: names.includes(pending.tool),
					bytesMatch: base64.length > 0 && body.includes(base64),
					result: after.slice(0, 600),
				});
				pending = null;
			}
			const userTexts = request.messages
				.filter((message) => message.role === "user")
				.map((message) =>
					typeof message.content === "string"
						? message.content
						: JSON.stringify(message.content),
				);
			const note = noteOf(userTexts.slice(-1));
			const next = note?.paths.find((path) => !asked.has(path));
			if (note && next) {
				asked.add(next);
				pending = { tool: note.tool, path: next };
				return sse(
					{ tool: note.tool, input: { path: next } },
					`call_${index}_${asked.size}`,
				);
			}
			return sse({ text: "Looked at it." }, "x");
		};
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: wiredFetch(edge),
			now: () => edge.state.now,
			socket: async () => {
				throw new Error("no socket in this test");
			},
		});
		const box = await runTurnRunnerBox({
			env: { ...CLEAN_ENV },
			client,
			machinesFor: () =>
				boxWorkspaceMachines({ edge: vmEdge, guest, now: () => Date.now() }),
			signalHandlers: false,
		});
		await box.dispatcher.drain();
		states.push(edge.row.state);
		messages.splice(0, messages.length, ...(edge.row.messages as unknown[]));
	}
	return {
		results,
		offered,
		portOps,
		states,
		expected,
		attachments: lastAttachments,
	};
}

// ---- a Claude Code thread ----------------------------------------------------
const RUNNER = "https://runner-a.test";
const RUNNER_HOME = "/home/runner";
const CLAUDE_SESSION = "33333333-3333-4333-8333-333333333333";
/** The runner box as the edge's signed calls reach it (box-claude-turn-e2e.test.ts). */
class FakeRunner {
	readonly files = new Map<string, string>();
	out = "";
	status: string | null = null;
	runs = "";
	onLaunch: (() => void) | null = null;
	shell = async (command: string) => {
		const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
		if (command.includes('/current" 2>/dev/null')) {
			const run = this.files.get(`${this.runs}/current`) ?? "";
			if (!run) return ok(`${RUNNER_HOME}\n\n`);
			const consumed = this.files.has(`${this.runs}/${run}/consumed`);
			return ok(
				`${RUNNER_HOME}\n${run}\n${consumed ? "consumed" : "active"}\n${this.files.get(`${this.runs}/session`) ?? ""}`,
			);
		}
		for (const write of command.matchAll(
			/printf %s '([^']*)' \| base64 -d (>>?) '([^']+)'/g,
		)) {
			const [, data = "", mode, path = ""] = write;
			const text = Buffer.from(data, "base64").toString("utf8");
			this.files.set(
				path,
				mode === ">>" ? (this.files.get(path) ?? "") + text : text,
			);
		}
		if (!command.includes("setsid nohup") && command.includes("base64 -d"))
			return ok();
		if (command.includes("setsid nohup")) {
			const run = /d='([^']+)'/.exec(command)?.[1] ?? "";
			this.files.set(`${run}/started`, "1");
			this.files.set(
				`${this.runs}/current`,
				run.slice(run.lastIndexOf("/") + 1),
			);
			const launched = this.onLaunch;
			this.onLaunch = null;
			setTimeout(() => launched?.(), 0);
			return ok();
		}
		const poll = /'([^']+)' (-?\d+) (\d+)(?: [\d.]+)?$/.exec(command);
		if (command.startsWith("python3 -c") && poll) {
			const [, dir = "", commit = "-1", limit = "0"] = poll;
			if (Number(limit) > 0 && / [\d.]+$/.test(command))
				await new Promise((resolve) => setTimeout(resolve, 5));
			const saved = Number(this.files.get(`${dir}/offset`) ?? "0");
			if (Number(commit) > saved) this.files.set(`${dir}/offset`, commit);
			const offset = Math.max(saved, Number(commit));
			const bytes = Buffer.from(this.out, "utf8");
			const data = bytes.subarray(offset, offset + Number(limit));
			const end = data.lastIndexOf(10);
			const lines: string[] = [];
			let next = offset;
			if (end >= 0) {
				let position = offset;
				for (const raw of data
					.subarray(0, end + 1)
					.toString()
					.split("\n")
					.slice(0, -1)) {
					lines.push(`${position}\t${raw}`);
					position += Buffer.byteLength(raw) + 1;
				}
				next = offset + end + 1;
			}
			return ok(
				[
					JSON.stringify({
						offset,
						next,
						status: this.status,
						size: bytes.length,
					}),
					...lines,
				].join("\n"),
			);
		}
		if (command.startsWith("stat -c %s ")) {
			const path = /'([^']+)'/.exec(command)?.[1] ?? "";
			return ok(String(Buffer.byteLength(this.file(path))));
		}
		if (command.startsWith("test -s ")) {
			const path = /'([^']+)'/.exec(command)?.[1] ?? "";
			return { exitCode: this.file(path) ? 0 : 1, stdout: "", stderr: "" };
		}
		if (command.includes("/consumed")) {
			const dir = /: > '([^']+)\/consumed'/.exec(command)?.[1] ?? "";
			const commit = /printf '%s' (\d+) > /.exec(command)?.[1];
			if (commit) this.files.set(`${dir}/offset`, commit);
			this.files.set(`${dir}/consumed`, "");
			return ok();
		}
		const session = /printf '%s' '([^']+)' > '([^']+)'$/.exec(command);
		if (session) {
			this.files.set(session[2] ?? "", session[1] ?? "");
			return ok();
		}
		if (command.startsWith("cat -- ")) {
			const path = /'([^']+)'/.exec(command)?.[1] ?? "";
			return ok(this.file(path));
		}
		return ok();
	};
	file(path: string) {
		if (path.endsWith(`/${CLAUDE_SESSION}.jsonl`) && this.out)
			return '{"type":"user"}\n';
		return this.files.get(path) ?? "";
	}
	emit(...events: unknown[]) {
		this.out += events.map((event) => `${JSON.stringify(event)}\n`).join("");
	}
	/** The prompt the step handed the `claude` process. */
	prompt() {
		for (const [path, text] of this.files)
			if (path.endsWith("/prompt")) return text;
		return "";
	}
}

async function claudeChat(turn: Turn) {
	const sent = await send(turn.text, turn.files);
	const expected = new Map(
		turn.files.map((file, i) => [
			`/tmp/ytimesy-attachments/${sent.attachments[i]?.id}/${sent.attachments[i]?.name}`,
			file.bytes.toString("base64"),
		]),
	);
	const edge = await fakeEdge();
	edge.row.messages = [{ role: "user", content: sent.content }] as never;
	edge.row.items = [
		{
			kind: "userMessage",
			id: "m1",
			text: turn.text,
			attachments: sent.attachments,
		},
	] as never;
	edge.row.items_from = "m1";
	edge.row.connection_id = null;
	edge.row.connection_revision = claudeCodeTurnRevision();
	edge.row.model_id = "claude-sonnet-5-5";
	edge.queue.push({ ...edge.row });
	const ids = { turnId: edge.row.id, sessionId: edge.row.session_id };
	const finalizes: unknown[] = [];
	const finalize = edge.ops.finalize;
	edge.ops.finalize = async (turn, body) => {
		finalizes.push(body);
		return finalize(turn, body);
	};
	type Call = {
		frame: Record<string, unknown>;
		sentAt: number;
		acked: boolean;
		reply: McpCallResult | null;
	};
	const calls = new Map<string, Call>();
	let listedTools: unknown[] | null = null;
	const table: ClaudeCallHold & ClaudeCallBoxSide = {
		insert: async (_ids, id, frame) => {
			if (!calls.has(id))
				calls.set(id, { frame, sentAt: 0, acked: false, reply: null });
		},
		reply: async (_ids, id) => calls.get(id)?.reply ?? null,
		abandon: async (_ids, id) => {
			if (!calls.get(id)?.acked) calls.delete(id);
		},
		finish: async (_ids, id) => {
			calls.delete(id);
		},
		take: async (_ids, { force, resendMs }) => {
			const at = Date.now();
			const due: Record<string, unknown>[] = [];
			for (const call of calls.values())
				if (
					!call.acked &&
					!call.reply &&
					(force || call.sentAt <= at - resendMs)
				) {
					call.sentAt = at;
					due.push(call.frame);
				}
			return due;
		},
		ack: async (_ids, callIds) => {
			for (const id of callIds) {
				const call = calls.get(id);
				if (call) call.acked = true;
			}
		},
		storeReply: async (_ids, id, reply) => {
			const call = calls.get(id);
			if (call && !call.reply) call.reply = reply;
		},
		storeTools: async (_ids, definitions) => {
			listedTools = [...definitions];
		},
	};
	const quick = (ms: number) =>
		new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 5)));
	const boxSocket = async (): Promise<BoxSocket> => {
		const handlers: ((data: string) => void)[] = [];
		let closed = false;
		let pumping = false;
		const toBox = {
			send: (data: string) => {
				wireText.push(data);
				queueMicrotask(() => {
					if (!closed) for (const handler of handlers) handler(data);
				});
			},
		};
		const tunnel = createTunnelServer(toBox.send, {
			allowed: isTunnelTurnPath,
			authorize: async () => true,
			handle: (request) => routeTurnBoxEdge(request, edge.deps),
			coalesceMs: 1,
		});
		return {
			send: (data) => {
				wireText.push(data);
				if (isTunnelFrameText(data)) {
					void tunnel.frame(data);
					return;
				}
				const parsed = JSON.parse(data) as { t: string; seq?: number };
				if (isClaudeRelayBoxMessage(parsed as never)) {
					void recordClaudeBoxMessage(table, ids, parsed as never).then(() => {
						if (pumping) return;
						pumping = true;
						void pumpClaudeCalls(
							table,
							ids,
							toBox,
							{ closed: () => closed, lastActivityAt: () => Date.now() },
							{ pause: quick },
						);
					});
					return;
				}
				toBox.send(
					JSON.stringify(
						edgeSocketMessage.parse({
							t: "ack",
							seq: parsed.seq ?? 0,
							ok: true,
						}),
					),
				);
			},
			close: () => {
				closed = true;
			},
			onMessage: (handler) => handlers.push(handler),
			onClose: () => undefined,
		};
	};

	const runner = new FakeRunner();
	runner.runs = `${RUNNER_HOME}/.ytimesy/claude-runs/${edge.row.id}`;
	const seen: {
		prompt: string;
		tools: string[];
		calls: {
			tool: string;
			path: string;
			reply: McpCallResult;
			bytesMatch: boolean;
		}[];
	} = { prompt: "", tools: [], calls: [] };
	// The `claude` process: it calls the tool its prompt's note names, on each path.
	runner.onLaunch = async () => {
		runner.emit({
			type: "system",
			subtype: "init",
			session_id: CLAUDE_SESSION,
			mcp_servers: [{ name: "ytimesy", status: "connected" }],
		});
		const listed = await relayedClaudeTools(
			async () => listedTools as never,
			quick,
		);
		seen.tools = listed.map((tool) => tool.name);
		seen.prompt = runner.prompt();
		const note = noteOf([seen.prompt]);
		for (const [n, path] of (note?.paths ?? []).entries()) {
			const tool = note?.tool as string;
			const id = `toolu_${n + 1}`;
			runner.emit({
				type: "assistant",
				message: {
					id: `msg_${n + 1}`,
					content: [
						{
							type: "tool_use",
							id,
							name: `mcp__ytimesy__${tool}`,
							input: { path },
						},
					],
				},
			});
			const reply = await relayClaudeCall(
				table,
				ids,
				{
					name: tool,
					args: { path },
					invocationId: id,
					timeoutMs: 60_000,
					graceMs: 0,
				},
				{ pause: quick },
			);
			const base64 = expected.get(path) ?? "";
			seen.calls.push({
				tool,
				path,
				reply,
				bytesMatch: base64.length > 0 && JSON.stringify(reply).includes(base64),
			});
			runner.emit({
				type: "user",
				message: {
					content: [
						{ type: "tool_result", tool_use_id: id, content: reply.text },
					],
				},
			});
		}
		runner.emit({
			type: "assistant",
			message: {
				id: "msg_end",
				content: [{ type: "text", text: "Looked at it." }],
			},
		});
		runner.emit({
			type: "result",
			subtype: "success",
			is_error: false,
			result: "Looked at it.",
			session_id: CLAUDE_SESSION,
			usage: { input_tokens: 10, output_tokens: 20 },
		});
		runner.status = "0";
	};

	const portOps: string[] = [];
	const ports = edge.state.ports as Ports;
	commonPorts(ports, owner("api"), { portOps });
	const receipts = new Map<string, unknown>();
	ports.commandReceipt = (async (args: {
		op: string;
		requestId?: string;
		response?: { id: string };
	}) => {
		if (args.op === "claim") {
			const done = receipts.get(args.requestId ?? "");
			return done ? { kind: "done", response: done } : { kind: "claimed" };
		}
		if (args.op === "complete" && args.response)
			receipts.set(args.response.id, args.response);
		if (args.op === "retained") return [];
		return null;
	}) as never;
	ports.claude = (async (args: {
		op: string;
		command?: string;
		path?: string;
		contents?: string;
	}) => {
		switch (args.op) {
			case "runner":
				return { baseUrl: RUNNER };
			case "exec":
				return runner.shell(args.command ?? "");
			case "write":
				runner.files.set(args.path ?? "", args.contents ?? "");
				return null;
			case "read":
				return { contents: runner.file(args.path ?? "") || null };
			case "disk":
				return 0.1;
			case "grant":
				return "ytcc1.grant.relay";
			case "transcriptUpload":
				return "prefix/claude-code-x.enc";
			case "transcriptDownload":
				return "";
			case "subscription":
				return {
					status: "connected",
					message: null,
					limitedUntil: null,
					connectedAt: 0,
				};
		}
		return null;
	}) as never;
	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: wiredFetch(edge),
		now: () => edge.state.now,
		socket: boxSocket,
	});
	const box = await runTurnRunnerBox({
		env: { ...CLEAN_ENV },
		client,
		machinesFor: () =>
			boxWorkspaceMachines({ edge: vmEdge, guest, now: () => Date.now() }),
		signalHandlers: false,
	});
	await box.dispatcher.drain();
	return { state: edge.row.state, seen, portOps, expected, finalizes };
}

/** The read-only helper's `read` (core shape) on the shared VM, as ytimesy-reader. */
async function readerRead(path: string) {
	const helper = "99999999-9999-4999-8999-999999999999";
	const machines = readerWorkspaceMachines(edgeMachines, {
		sessionId: helper,
		sessionRoot: `/tmp/ytimesy-sessions/${helper}`,
		scope: (text) => text,
	});
	const { tools } = leanShapeTools("core", {}, {
		sessionId: helper,
		turnId: "reader-turn",
		signal: new AbortController().signal,
		workspace: async () => ({ machines, vm: VM, cwd: REPO }),
		once: (_request: string, _fingerprint: string, run: () => unknown) => run(),
		installHelpers: async () => undefined,
	} as never);
	try {
		const output = await (
			tools.read as {
				execute: (input: unknown, options: unknown) => Promise<unknown>;
			}
		).execute({ path }, { toolCallId: "r1", messages: [] });
		return { ok: true as const, output: output as Record<string, unknown> };
	} catch (error) {
		return { ok: false as const, error: (error as Error).message };
	}
}

const report: Record<string, unknown> = {};
const log = (name: string, value: unknown) => {
	report[name] = value;
	process.stdout.write(`ATTACH ${name} ${JSON.stringify(value)}\n`);
};

describe.skipIf(!enabled)("attached files on a turn box, real Linux VM", () => {
	beforeAll(() => {
		process.env = scopedEnv;
		globalThis.fetch = storageFetch;
		ensureVmImage();
		execFileSync("docker", [
			"run",
			"-d",
			"--rm",
			"--privileged",
			"--label",
			"ytimesy-attach-verify=1",
			"--name",
			VM,
			"ytimesy-rehearsal-vm:2",
			"sleep",
			"infinity",
		]);
		root(`set -e
install -d -o ubuntu -g ubuntu ${REPO}
cd ${REPO} && sudo -u ubuntu git init -q -b main . && sudo -u ubuntu git -c user.email=a@b -c user.name=a commit -q --allow-empty -m init
printf '%s' ${REPO} > /tmp/ytimesy-project-cwd && chown ubuntu:ubuntu /tmp/ytimesy-project-cwd`);
	}, 300_000);
	afterAll(() => {
		process.env = realEnv;
		globalThis.fetch = realFetch;
		spawnSync("docker", ["rm", "-f", VM]);
		process.stdout.write(`ATTACH-REPORT ${JSON.stringify(report)}\n`);
	});

	it("1. an API-key thread: the model's image tool returns the exact bytes", async () => {
		const image = png(3, 2, [200, 30, 30]);
		const chat = await apiKeyChat([
			{
				text: "what is wrong here?",
				files: [{ name: "screenshot.png", bytes: image }],
			},
		]);
		log("apiKey", {
			states: chat.states,
			results: chat.results,
			imageToolsOffered: chat.offered[0]?.filter((name) =>
				["read", "view_image"].includes(name),
			),
			portOps: chat.portOps.filter((op) => op === "writeAttachmentsToVm"),
			warnings: warnings.filter((w) => w.includes("Attached files")),
		});
		expect(chat.states).toEqual(["completed"]);
		expect(chat.results).toHaveLength(1);
		expect(chat.results[0]?.offered).toBe(true);
		expect(chat.results[0]?.bytesMatch).toBe(true);
	}, 300_000);

	it("2. a Claude Code thread: the note's tool (read) returns the exact bytes", async () => {
		const image = png(4, 4, [30, 200, 30]);
		const chat = await claudeChat({
			text: "and this one?",
			files: [{ name: "claude shot.png", bytes: image }],
		});
		log("claudeCode", {
			state: chat.state,
			noteTool: noteOf([chat.seen.prompt])?.tool ?? null,
			calls: chat.seen.calls.map((call) => ({
				tool: call.tool,
				path: call.path,
				offered: chat.seen.tools.includes(call.tool),
				bytesMatch: call.bytesMatch,
				isError: call.reply.isError,
				text: call.reply.text.slice(0, 300),
			})),
			portOps: chat.portOps.filter((op) => op === "writeAttachmentsToVm"),
			...(chat.state === "completed"
				? {}
				: { finalized: JSON.stringify(chat.finalizes).slice(-1500), warnings }),
		});
		expect(chat.state).toBe("completed");
		expect(chat.seen.calls).toHaveLength(1);
		expect(chat.seen.tools).toContain(chat.seen.calls[0]?.tool);
		expect(chat.seen.calls[0]?.bytesMatch).toBe(true);
	}, 300_000);

	it("3. a read-only helper reads an attachment the lead was given", async () => {
		const image = png(2, 5, [30, 30, 200]);
		// The lead's turn first (it writes the file); then the reader opens it.
		// The edge's shell creates private files here (umask 077), the strict case.
		edgeUmask = "077";
		const chat = await apiKeyChat([
			{
				text: "a reader should look",
				files: [{ name: "for-reader.png", bytes: image }],
			},
		]).finally(() => {
			edgeUmask = null;
		});
		const [path] = [...chat.expected.keys()];
		// Without the box path (before the fix) the file never arrives; the
		// object path's own write (the edge's machines) puts it there, so the
		// reader's permissions are still tested.
		const onVm = !spawnSync("docker", [
			"exec",
			VM,
			"test",
			"-f",
			path as string,
		]).status;
		if (!onVm) {
			const [attachment] = chat.attachments;
			edgeUmask = "077";
			await edgeScope
				.run(true, () =>
					materializeMessageAttachments(
						edgeMachines,
						VM as never,
						CHAT.userId,
						CHAT.id,
						[attachment as MessageAttachment],
					),
				)
				.finally(() => {
					edgeUmask = null;
				});
		}
		const listing = root(
			`stat -c '%A %U %n' /tmp/ytimesy-attachments "$(dirname '${path}')" '${path}' 2>&1 || true`,
		);
		const read = await readerRead(path as string);
		const base64 = image.toString("base64");
		log("reader", {
			path,
			writtenBy: onVm ? "box turn (edge port)" : "object path (test wrote it)",
			listing: listing.trim().split("\n"),
			ok: read.ok,
			bytesMatch: read.ok && JSON.stringify(read.output).includes(base64),
			error: read.ok ? null : read.error,
		});
		expect(onVm).toBe(true);
		expect(read.ok).toBe(true);
		expect(read.ok && JSON.stringify(read.output).includes(base64)).toBe(true);
	}, 300_000);

	it("4. two files in one message, and a file on a later message of the same chat", async () => {
		const chat = await apiKeyChat([
			{
				text: "compare these",
				files: [
					{ name: "before.png", bytes: png(5, 1, [10, 20, 30]) },
					{ name: "after.png", bytes: png(1, 5, [40, 50, 60]) },
				],
			},
			{
				text: "now this",
				files: [{ name: "later.png", bytes: png(6, 6, [70, 80, 90]) }],
			},
		]);
		log("twoAndLater", {
			states: chat.states,
			results: chat.results.map(({ tool, path, offered, bytesMatch }) => ({
				tool,
				path,
				offered,
				bytesMatch,
			})),
		});
		expect(chat.states).toEqual(["completed", "completed"]);
		expect(chat.results).toHaveLength(3);
		for (const result of chat.results) expect(result.bytesMatch).toBe(true);
	}, 600_000);

	it("5. no storage credential reaches the box: its reads, the wire, the VM", async () => {
		const onVm = SENTINELS.map((value) => {
			const found = spawnSync(
				"docker",
				[
					"exec",
					"-u",
					"0",
					VM,
					"sh",
					"-c",
					// Everything the turns could have written: not the image's own /usr.
					`grep -rlF -- "$1" /tmp /home /root /etc /var/tmp /run 2>/dev/null | head -5`,
					"sh",
					value,
				],
				{ encoding: "utf8" },
			).stdout.trim();
			return found;
		});
		const wire = wireText.join("\n");
		const onWire = SENTINELS.filter((value) => wire.includes(value));
		const boxStorage = storageCalls.filter((call) => !call.fromEdge);
		log("secrets", {
			boxSecretReads: [...new Set(boxSecretReads)],
			boxStorageCalls: boxStorage.length,
			edgeStorageCalls: storageCalls.filter((call) => call.fromEdge).length,
			onWire,
			onVm: onVm.filter(Boolean),
			wireBytes: wire.length,
			databaseCalls: hoisted.dbStacks.length,
			// Who asked the (absent) database, by the first frame past the mock.
			databaseCallers: [
				...new Set(
					hoisted.dbStacks.map(
						(stack) =>
							stack
								.split("\n")[2]
								?.trim()
								.replace(/\(.*\/src\//, "(src/") ?? "",
					),
				),
			],
		});
		expect(boxStorage).toEqual([]);
		expect(onWire).toEqual([]);
		expect(onVm.filter(Boolean)).toEqual([]);
		expect(
			[...new Set(boxSecretReads)].filter((key) =>
				/R2_|TOKEN_VAULT|BETTER_AUTH|SUPABASE_STORAGE|EVALUATION_CHECKPOINT/.test(
					key,
				),
			),
		).toEqual([]);
	});
});

// The metadata the edge reads for the turn's chat (its VM is this container).
hoisted.metadata = owner("api");
