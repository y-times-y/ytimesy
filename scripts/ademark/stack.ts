// The local stack the ADEMark-style measurements run the packaged desktop app
// against: production web build in wrangler dev --local, a throwaway Postgres
// database (the rehearsal container), the edge's device API in this process,
// a seeded user with chats, and a scripted Anthropic-format model server that
// answers at once (the "replay server") and records every request it gets.
//
//   YTIMESY_TARGET=cloudflare pnpm build      # once
//   node --import tsx scripts/ademark/stack.ts --out <dir> [--port 8801]
//
// It writes <dir>/stack.json (origin, cookie, model URL, chat ids) when ready
// and runs until stopped (SIGINT). Never touches a hosted database.
import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import {
	createServer as createHttpServer,
	request as httpRequest,
	type IncomingMessage,
} from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { isDeviceHubPath } from "../../src/domain/device-hub-protocol";
import { generateTurnBoxKeyPair } from "../../src/domain/turn-box-grant";
import { freshDatabase } from "../rehearsal/db";
import { applyRehearsalEnvironment } from "../rehearsal/env";

const { values } = parseArgs({
	allowNegative: true,
	options: {
		out: { type: "string" },
		port: { type: "string", default: "8861" },
		dist: { type: "string", default: "dist" },
		threads: { type: "string", default: "25" },
		long: { type: "string", default: "2000" },
		// The server side of local-first (YTIMESY_LOCAL_FIRST): chats on a computer keep their content there.
		"local-first": { type: "boolean", default: true },
		// The local-only rollout (YTIMESY_LOCAL_ONLY): the web lists, reads, sends to and stops a computer's chats live through the hub.
		"local-only": { type: "boolean", default: false },
		// Who the local-only rollout is on: everyone ("*", the default) or only the seeded first user (the second user's computer chats are then held by the server).
		"local-only-for": { type: "string", default: "*" },
		// The REAL DeviceHub (wrangler dev --local) behind the edge URL, with the rehearsal database as its ops: the web Worker's signed reads/notifications and the computer's socket and inbox all go through it.
		hub: { type: "boolean", default: false },
		// The edge's once-a-minute lease sweep (production runs it from cron): every 10 s here, so a killed app's turn is requeued or failed as in production.
		sweep: { type: "boolean", default: false },
		// In-process stand-in for the edge's background jobs (a finished helper wakes its lead): the helper-event and peer-message queues, worked here (production: the edge executor via YTIMESY_BACKGROUND_WORKFLOW_URL).
		wake: { type: "boolean", default: false },
		// A brand-new account: signed in, legal terms accepted, and nothing else (no project, workspace, chat, GitHub, agent login).
		"fresh-user": { type: "boolean", default: false },
		// A second signed-in user (stack.json `cookie2`): for proofs that another user is refused.
		"second-user": { type: "boolean", default: false },
		// The second user gets a repository project of their own, like the first (their computer chats are held by the server when they are off the local-only rollout).
		"second-user-project": { type: "boolean", default: false },
		// One more signed-in person, brand new: no project, no chat, nothing connected (stack.json `cookieNew`).
		"new-user": { type: "boolean", default: false },
		// Who gets "make the app your own" (YTIMESY_CUSTOMIZATION_USERS, src/domain/customization-flag.ts):
		// everyone by default here; "first-user" only the seeded person (the second user has it off); "" nobody.
		customization: { type: "string", default: "*" },
		// The oldest desktop app the server supports (YTIMESY_DESKTOP_MIN_VERSION, /api/version): an app below it shows 'Update required'.
		"desktop-min": { type: "string" },
		// The latest stable desktop version /api/version names (YTIMESY_DESKTOP_LATEST_STABLE).
		"desktop-latest": { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const root = resolve(import.meta.dirname, "../..");
const dist = resolve(values.dist);
const port = Number(values.port);
const origin = `http://127.0.0.1:${port}`;
const requestLog = join(out, "model-requests.jsonl");
writeFileSync(requestLog, "");

const turn = (n: number, tag: string) => [
	{
		kind: "userMessage",
		id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
		text: `${tag} ${n}: the config is read on every request. Can you fix that?`,
	},
	{
		kind: "agentMessage",
		id: `agent-${tag}-${n}`,
		text: `Here is the fix for ${tag} ${n}.\n\n\`\`\`ts\nexport function readConfig(raw: string | null) {\n\treturn raw ? JSON.parse(raw) : null;\n}\n\`\`\`\n\nNothing else changes.`,
		phase: "final_answer",
	},
];

/** Signs a user in: the cookie value their browser would hold. */
async function signIn(userId: string) {
	const { database } = await import("../../src/server/adapters/database");
	const token = randomBytes(24).toString("base64url");
	await database().query(
		`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
		[randomUUID(), token, userId],
	);
	const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "")
		.update(token)
		.digest("base64");
	return encodeURIComponent(`${token}.${signature}`);
}

/** A person who just signed up and accepted the terms, and did nothing else yet. */
async function createNewUser(name: string) {
	const { database } = await import("../../src/server/adapters/database");
	const { recordLegalAcceptance } = await import(
		"../../src/server/adapters/legal-acceptance"
	);
	const userId = `fresh-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
	await database().query(
		`insert into auth_user(id,name,email,"emailVerified") values($1,$2,$3,true)`,
		[userId, name, `${userId}@ytimesy-eval.invalid`],
	);
	await recordLegalAcceptance(userId, "signup");
	return userId;
}

async function seed() {
	const { seedOwner, createRehearsalUser } = await import("../rehearsal/seed");
	const { harnessVariantFromFlags } = await import(
		"../../src/domain/harness-variant"
	);
	const { insertAgentSession } = await import(
		"../../src/server/adapters/agent-sessions"
	);
	const { database } = await import("../../src/server/adapters/database");
	const { recordLegalAcceptance } = await import(
		"../../src/server/adapters/legal-acceptance"
	);
	if (values["fresh-user"]) {
		const userId = await createNewUser("New user");
		return {
			threads: [] as string[],
			long: "",
			userId,
			cookie: await signIn(userId),
			cookie2: undefined as string | undefined,
			cookieNew: undefined as string | undefined,
		};
	}
	const owner = await seedOwner();
	const user = await createRehearsalUser(
		owner,
		"ademark",
		// ADEMARK_VARIANT="subagents=on,..." seeds the user with those flags.
		harnessVariantFromFlags(
			process.env.ADEMARK_VARIANT ? process.env.ADEMARK_VARIANT.split(";") : [],
		),
	);
	await recordLegalAcceptance(user.userId, "signup");
	const make = async (title: string, items: unknown[], seconds: number) => {
		const session = await insertAgentSession({
			userId: user.userId,
			projectId: user.projectId,
			workspaceId: user.workspaceId,
			harness: "api",
			title,
			listedModelId: "gpt-6.1-sol",
		});
		await database().query(
			`update agent_session set status='ready', items=$2::jsonb,
				updated_at=now() - make_interval(secs => $3), created_at=now() - make_interval(secs => $3)
			 where id=$1`,
			[session.id, JSON.stringify(items), seconds],
		);
		return session.id as string;
	};
	const threads: string[] = [];
	for (let i = 1; i <= Number(values.threads); i++)
		threads.push(
			await make(
				`Thread ${i}`,
				[1, 2, 3].flatMap((n) => turn(n, `T${i}`)),
				60 * i,
			),
		);
	// About `long` messages: half user, half agent.
	const pairs = Math.floor(Number(values.long) / 2);
	const longItems = Array.from({ length: pairs }, (_, i) =>
		turn(i + 1, "L"),
	).flat();
	const long = await make("Long thread", longItems, 5);
	const token = randomBytes(24).toString("base64url");
	await database().query(
		`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
		[randomUUID(), token, user.userId],
	);
	const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "")
		.update(token)
		.digest("base64");
	// A second user, signed in, with no computer: someone who must be refused the first user's.
	let cookie2: string | undefined;
	if (values["second-user"]) {
		let other = `eval-second-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
		if (values["second-user-project"]) {
			other = (await createRehearsalUser(owner, "ademark-second", {})).userId;
		} else
			await database().query(
				`insert into auth_user(id,name,email,"emailVerified") values($1,$2,$3,true)`,
				[other, "Second user", `${other}@ytimesy-eval.invalid`],
			);
		await recordLegalAcceptance(other, "signup");
		const otherToken = randomBytes(24).toString("base64url");
		await database().query(
			`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
			[randomUUID(), otherToken, other],
		);
		const otherSignature = createHmac(
			"sha256",
			process.env.BETTER_AUTH_SECRET ?? "",
		)
			.update(otherToken)
			.digest("base64");
		cookie2 = encodeURIComponent(`${otherToken}.${otherSignature}`);
	}
	return {
		threads,
		long,
		userId: user.userId,
		cookie: encodeURIComponent(`${token}.${signature}`),
		cookie2,
		cookieNew: values["new-user"]
			? await signIn(await createNewUser("Maya Chen"))
			: undefined,
	};
}

const work = await mkdtemp(join(tmpdir(), "ademark-stack-"));
const databaseUrl = await freshDatabase(root, `ademark_${port}`);
const before = { ...process.env };
applyRehearsalEnvironment(databaseUrl);
// No phone is ever rung from here: what would go out is written down.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	if (
		!String(input instanceof Request ? input.url : input).startsWith(
			"https://exp.host/",
		)
	)
		return realFetch(input, init);
	const messages = JSON.parse(String(init?.body)) as unknown[];
	for (const message of messages)
		appendFileSync(join(out, "phone.jsonl"), `${JSON.stringify(message)}\n`);
	return Response.json({ data: messages.map(() => ({ status: "ok" })) });
};
const { startHubHarness } = await import(
	"../../src/server/edge/device-hub/test-harness"
);
const hubOps = async (
	op: string,
	input: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> => {
	const { localDeviceActive, markDeviceOffline, touchLocalDevice } =
		await import("../../src/server/adapters/local-devices");
	const { ackInbox, listInbox } = await import(
		"../../src/server/adapters/local-chat-inbox"
	);
	const userId = String(input.userId);
	const deviceId = String(input.deviceId);
	if (op === "active")
		return { active: await localDeviceActive(userId, deviceId) };
	if (op === "present") {
		const i = input as {
			running: number;
			name?: string;
			platform?: string;
			version?: string;
			capabilities?: unknown;
			publicKey?: string;
		};
		return {
			active: await touchLocalDevice(userId, deviceId, {
				running: i.running,
				...(i.name ? { name: i.name } : {}),
				...(i.platform ? { platform: i.platform } : {}),
				...(i.version ? { version: i.version } : {}),
				...(i.capabilities ? { capabilities: i.capabilities as never } : {}),
				...(i.publicKey ? { publicKey: i.publicKey } : {}),
				viaHub: true,
			}),
		};
	}
	if (op === "offline") {
		await markDeviceOffline(userId, deviceId);
		return {};
	}
	if (op === "changed") {
		const { noteHubSignals } = await import(
			"../../src/server/adapters/user-hub-store"
		);
		const { hubTopic } = await import("../../src/domain/user-hub");
		await noteHubSignals(userId, [hubTopic.local(String(input.chatId))]);
		return {};
	}
	if (op === "ended") {
		const { tellPhonesOfComputerThread } = await import(
			"../../src/server/adapters/phone-notifications"
		);
		await tellPhonesOfComputerThread({
			userId,
			deviceId,
			chatId: String(input.chatId),
			end: input.end as never,
		});
		return {};
	}
	if (op === "inbox-list") return { rows: await listInbox(userId, deviceId) };
	if (op === "inbox-ack")
		return {
			n: await ackInbox(userId, deviceId, input.ids as string[]),
		};
	return undefined;
};
const hubHarness = values.hub
	? await startHubHarness({ ops: hubOps })
	: undefined;
const keys = hubHarness?.keys ?? (await generateTurnBoxKeyPair());
Object.assign(process.env, {
	...(hubHarness
		? {
				YTIMESY_REALTIME_URL: `http://127.0.0.1:${port + 100}`,
				YTIMESY_REALTIME_SECRET: hubHarness.secret,
			}
		: {}),
	APP_URL: origin,
	BETTER_AUTH_URL: origin,
	YTIMESY_LOCAL_DEVICES: "*",
	YTIMESY_USER_HUB_USERS: "*",
	...(values["local-first"] ? { YTIMESY_LOCAL_FIRST: "*" } : {}),
	...(values["local-only"] ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
	...(values["desktop-min"]
		? { YTIMESY_DESKTOP_MIN_VERSION: values["desktop-min"] }
		: {}),
	...(values["desktop-latest"]
		? { YTIMESY_DESKTOP_LATEST_STABLE: values["desktop-latest"] }
		: {}),
	FREESTYLE_API_KEY: "ademark-unused",
	TURN_BOX_EDGE_PRIVATE_KEY: keys.privateKey,
	TURN_BOX_EDGE_PUBLIC_KEY: keys.publicKey,
	YTIMESY_DEVICE_EDGE_URL: `http://127.0.0.1:${port + 100}`,
});
const workerEnv = Object.entries(process.env).filter(
	([key, value]) =>
		before[key] !== value && value !== undefined && key !== "DATABASE_URL",
);

// ---- the edge's device API ---------------------------------------------------
const edgePort = port + 100;
const { routeTurnBoxEdge } = await import(
	"../../src/server/edge/turn-box-routes"
);
const { createTurnBoxEdgeOps } = await import(
	"../../src/server/adapters/turn-box-edge"
);
const { TurnBoxReplayGuard } = await import("../../src/domain/turn-box-grant");
const edgeDeps = {
	publicKey: keys.publicKey,
	privateKey: keys.privateKey,
	boxUsers: new Set<string>(),
	deviceUsers: new Set(["*"]),
	// `machines` serves a computer's own send registration (device/start); a chat on
	// a computer never touches a cloud workspace, so none exist here.
	// ADEMARK_NO_EDGE_MACHINES=1: an edge with none, as the development one
	// (scripts/desktop-dev.ts) is.
	ops: process.env.ADEMARK_NO_EDGE_MACHINES
		? createTurnBoxEdgeOps((run) => run())
		: createTurnBoxEdgeOps((run) => run(), { machines: () => ({}) as never }),
	replay: new TurnBoxReplayGuard(),
	forwardSocket: async () => new Response(null, { status: 503 }),
};
async function readBody(request: IncomingMessage) {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}
// A simulated network round trip on every request the computer makes to the
// edge: the milliseconds in <out>/edge-delay-ms (read per request, so a test
// can change it without a restart; absent or 0: none).
const delayFile = join(out, "edge-delay-ms");
const edgeRequestsLog = join(out, "edge-requests.jsonl");
writeFileSync(edgeRequestsLog, "");
const edgeDelay = () => {
	try {
		return Number(readFileSync(delayFile, "utf8")) || 0;
	} catch {
		return 0;
	}
};
// The server out of reach for the computer (the outbox proof): while the file
// <out>/edge-down exists every request to the edge is answered 503. Each send
// registration (device/start) and its status is logged to <out>/edge-log.jsonl.
const downFile = join(out, "edge-down");
const edgeLog = join(out, "edge-log.jsonl");
/** Why a registration was refused (the code and its short message); a granted one logs nothing of its answer (it carries a grant). */
async function refusalOf(answer: Response) {
	try {
		const body = (await answer.clone().json()) as {
			ok?: boolean;
			code?: string;
			message?: string;
		};
		return body.ok === false
			? { refusal: { code: body.code, message: body.message } }
			: {};
	} catch {
		return {};
	}
}
writeFileSync(edgeLog, "");
const edgeServer = createHttpServer(async (request, response) => {
	const arrivedAt = Date.now();
	if (
		hubHarness &&
		isDeviceHubPath(new URL(request.url ?? "/", "http://x").pathname)
	) {
		const hub = new URL(hubHarness.url);
		const upstream = httpRequest(
			{
				host: hub.hostname,
				port: hub.port,
				method: request.method,
				path: request.url,
				headers: request.headers,
			},
			(answer) => {
				appendFileSync(
					join(out, "edge-hub.jsonl"),
					`${JSON.stringify({ at: Date.now(), method: request.method, path: request.url, status: answer.statusCode })}\n`,
				);
				response.writeHead(answer.statusCode ?? 502, answer.headers);
				answer.pipe(response);
			},
		);
		upstream.on("error", () => {
			response.writeHead(502);
			response.end();
		});
		request.pipe(upstream);
		return;
	}
	try {
		const raw = await readBody(request);
		const lag = edgeDelay();
		if (lag) await delay(lag);
		// One line per request the computer makes to the edge, for finding where a
		// slow first word spent its time (path, arrival, the injected lag, handling
		// time after it; no content).
		response.once("finish", () =>
			appendFileSync(
				edgeRequestsLog,
				`${JSON.stringify({
					at: arrivedAt,
					path: (request.url ?? "").slice(0, 60),
					lag,
					handledMs: Date.now() - arrivedAt - lag,
				})}\n`,
			),
		);
		if (existsSync(downFile)) {
			if ((request.url ?? "").includes("/device/start"))
				appendFileSync(
					edgeLog,
					`${JSON.stringify({ at: Date.now(), path: "device/start", status: 503 })}\n`,
				);
			response.writeHead(503);
			return response.end("down");
		}
		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers))
			if (typeof value === "string") headers.set(name, value);
		const answer = await routeTurnBoxEdge(
			new Request(`http://127.0.0.1:${edgePort}${request.url}`, {
				method: request.method,
				headers,
				...(raw.length ? { body: raw } : {}),
			}),
			edgeDeps as never,
		);
		if ((request.url ?? "").includes("/device/start"))
			appendFileSync(
				edgeLog,
				`${JSON.stringify({ at: Date.now(), path: "device/start", status: answer.status, ...(await refusalOf(answer)) })}\n`,
			);
		const gzip = answer.headers.get("content-encoding") === "gzip";
		const body = Buffer.from(await answer.arrayBuffer());
		response.writeHead(
			answer.status,
			Object.fromEntries(
				[...answer.headers].filter(
					([name]) => name !== "content-length" && name !== "content-encoding",
				),
			),
		);
		response.end(gzip ? gunzipSync(body) : body);
	} catch (error) {
		response.writeHead(500);
		response.end(String(error));
	}
});
if (hubHarness)
	edgeServer.on("upgrade", (request, socket, head) => {
		const hub = new URL(hubHarness.url);
		const upstream = netConnect(Number(hub.port), hub.hostname, () => {
			upstream.write(
				`${request.method} ${request.url} HTTP/1.1\r\n${Object.entries(
					request.headers,
				)
					.map(([name, value]) => `${name}: ${value}`)
					.join("\r\n")}\r\n\r\n`,
			);
			if (head.length) upstream.write(head);
			socket.pipe(upstream);
			upstream.pipe(socket);
		});
		upstream.on("error", () => socket.destroy());
		socket.on("error", () => upstream.destroy());
	});
await new Promise<void>((done) =>
	edgeServer.listen(edgePort, "127.0.0.1", done),
);

// ---- the replay model server --------------------------------------------------
const MODEL = "claude-sonnet-5-5";
const sse = (type: string, data: object) =>
	`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const head = (id: string) =>
	sse("message_start", {
		message: {
			id,
			type: "message",
			role: "assistant",
			model: MODEL,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 5, output_tokens: 1 },
		},
	}) +
	sse("content_block_start", {
		index: 0,
		content_block: { type: "text", text: "" },
	});
const tail =
	sse("content_block_stop", { index: 0 }) +
	sse("message_delta", {
		delta: { stop_reason: "end_turn", stop_sequence: null },
		usage: { output_tokens: 3 },
	}) +
	sse("message_stop", {});
const delta = (text: string) =>
	sse("content_block_delta", {
		index: 0,
		delta: { type: "text_delta", text },
	});
function firstUserText(body: string) {
	try {
		const first = (
			JSON.parse(body) as {
				messages?: { role: string; content: string | { text?: string }[] }[];
			}
		).messages?.find((m) => m.role === "user");
		const c = first?.content;
		return typeof c === "string"
			? c
			: (c ?? []).map((b) => b.text ?? "").join("");
	} catch {
		return "";
	}
}
/**
 * A scripted conversation (the move-to-cloud proof): <out>/model-script.json
 * maps a needle to steps. The newest plain user message that contains a needle
 * picks the script; the step is the number of tool calls the model already made
 * since that message. A step is { text } or { tool, input }; "$PLAN_ID" in an
 * input is the last plan id any tool result in the history carried.
 */
type ScriptStep = { text: string } | { tool: string; input: unknown };
function scriptedStep(body: string): ScriptStep | null {
	let script: Record<string, ScriptStep[]>;
	try {
		script = JSON.parse(readFileSync(join(out, "model-script.json"), "utf8"));
	} catch {
		return null;
	}
	type Block = { type?: string; text?: string };
	let messages: { role: string; content: string | Block[] }[];
	try {
		messages = (JSON.parse(body) as { messages: typeof messages }).messages;
	} catch {
		return null;
	}
	const plain = (m: { content: string | Block[] }) =>
		typeof m.content === "string"
			? m.content
			: m.content
					.filter((b) => b.type === "text")
					.map((b) => b.text ?? "")
					.join("");
	let last = -1;
	messages.forEach((m, i) => {
		if (m.role === "user" && plain(m).trim()) last = i;
	});
	if (last === -1) return null;
	const text = plain(messages[last] as { content: string | Block[] });
	const needle = Object.keys(script).find((key) => text.includes(key));
	if (!needle) return null;
	const used = messages
		.slice(last + 1)
		.filter((m) => m.role === "assistant" && typeof m.content !== "string")
		.flatMap((m) => m.content as Block[])
		.filter((b) => b.type === "tool_use").length;
	const steps = script[needle] as ScriptStep[];
	const step = steps[Math.min(used, steps.length - 1)] as ScriptStep;
	const ids = [...body.matchAll(/planId\\*"\s*:\s*\\*"([0-9a-f-]{36})/g)];
	const planId = ids.at(-1)?.[1] ?? "no-plan-id";
	const results = toolResultsOf(messages as ToolMessage[]);
	logToolResults(results);
	return JSON.parse(
		refsIn(JSON.stringify(step).replaceAll("$PLAN_ID", planId), results),
	);
}

type ToolBlock = {
	type?: string;
	id?: string;
	tool_use_id?: string;
	name?: string;
	content?: unknown;
};
type ToolMessage = { role: string; content: string | ToolBlock[] };
/** Every tool result in the history, with the tool's name and the text it carried. */
function toolResultsOf(messages: ToolMessage[]) {
	const names = new Map<string, string>();
	const found: { id: string; name: string; text: string }[] = [];
	for (const message of messages) {
		if (typeof message.content === "string") continue;
		for (const block of message.content) {
			if (block.type === "tool_use" && block.id && block.name)
				names.set(block.id, block.name);
			if (block.type === "tool_result" && block.tool_use_id) {
				const raw = block.content;
				const text =
					typeof raw === "string"
						? raw
						: Array.isArray(raw)
							? raw
									.map(
										(part: {
											type?: string;
											text?: string;
											source?: { data?: string };
										}) => {
											if (part.type === "text") return part.text ?? "";
											// A picture the tool returned (browser_screenshot): kept beside the log.
											if (part.type === "image" && part.source?.data)
												writeFileSync(
													join(out, `tool-image-${block.tool_use_id}.png`),
													Buffer.from(part.source.data, "base64"),
												);
											return `[${part.type}]`;
										},
									)
									.join("")
							: JSON.stringify(raw ?? "");
				found.push({
					id: block.tool_use_id,
					name: names.get(block.tool_use_id) ?? "?",
					text,
				});
			}
		}
	}
	return found;
}
const loggedToolResults = new Set<string>();
/** <out>/tool-results.jsonl: what each tool answered the scripted model (the proofs read it). */
function logToolResults(results: { id: string; name: string; text: string }[]) {
	for (const result of results) {
		if (loggedToolResults.has(result.id)) continue;
		loggedToolResults.add(result.id);
		appendFileSync(
			join(out, "tool-results.jsonl"),
			`${JSON.stringify({ at: Date.now(), ...result, text: result.text.slice(0, 20000) })}\n`,
		);
	}
}
/** "$JS[x]" (quoted) in a step: the number `x` of the newest browser_js result that is a JSON object. */
function refsIn(
	text: string,
	results: { name: string; text: string }[],
): string {
	if (!text.includes("$JS[")) return text;
	let found: Record<string, unknown> = {};
	for (const result of results) {
		if (result.name !== "browser_js") continue;
		try {
			const parsed = JSON.parse(result.text) as unknown;
			if (parsed && typeof parsed === "object")
				found = parsed as Record<string, unknown>;
		} catch {
			// not JSON: keep the earlier result
		}
	}
	return text.replace(/"\$JS\[([^\]]+)\]"/g, (_all, key: string) =>
		JSON.stringify(found[key] ?? 0),
	);
}
const toolUse = (id: string, step: { tool: string; input: unknown }) =>
	sse("message_start", {
		message: {
			id,
			type: "message",
			role: "assistant",
			model: MODEL,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 5, output_tokens: 1 },
		},
	}) +
	sse("content_block_start", {
		index: 0,
		content_block: {
			type: "tool_use",
			id: `toolu_${id}`,
			name: step.tool,
			input: {},
		},
	}) +
	sse("content_block_delta", {
		index: 0,
		delta: {
			type: "input_json_delta",
			partial_json: JSON.stringify(step.input),
		},
	}) +
	sse("content_block_stop", { index: 0 }) +
	sse("message_delta", {
		delta: { stop_reason: "tool_use", stop_sequence: null },
		usage: { output_tokens: 3 },
	}) +
	sse("message_stop", {});
let calls = 0;
const modelServer = createHttpServer(async (request, response) => {
	const body = (await readBody(request)).toString("utf8");
	const url = request.url ?? "";
	if (url.startsWith("/v1/models/")) {
		response.setHeader("content-type", "application/json");
		return response.end(
			JSON.stringify({ id: MODEL, type: "model", display_name: MODEL }),
		);
	}
	if (url.startsWith("/v1/messages")) {
		calls++;
		const text = firstUserText(body);
		appendFileSync(
			requestLog,
			`${JSON.stringify({ n: calls, at: Date.now(), firstUser: text.slice(0, 80), bytes: body.length, body })}\n`,
		);
		response.setHeader("content-type", "text/event-stream");
		if (text.includes("STREAM")) {
			// Agents streaming for minutes: small deltas, 25 per second, ~4 minutes.
			response.write(head(`msg_${calls}`));
			let n = 0;
			const timer = setInterval(() => {
				response.write(delta(`word${n++} `));
				if (n >= 6000) {
					clearInterval(timer);
					response.end(tail);
				}
			}, 40);
			request.on("close", () => clearInterval(timer));
			return;
		}
		// A slow model (the queue proof: a message sent while a turn runs): the
		// milliseconds in <out>/model-delay-ms, read per request, held before the answer.
		try {
			const hold = Number(readFileSync(join(out, "model-delay-ms"), "utf8"));
			if (hold > 0) await delay(hold);
		} catch {
			// no knob: the answer arrives at once
		}
		const step = scriptedStep(body);
		if (step) {
			return response.end(
				"tool" in step
					? toolUse(`msg_${calls}`, step)
					: head(`msg_${calls}`) + delta(step.text) + tail,
			);
		}
		// Replay: the answer arrives at once.
		return response.end(
			head(`msg_${calls}`) + delta("Hello there, friend.") + tail,
		);
	}
	response.writeHead(404);
	response.end();
});
await new Promise<void>((done) => modelServer.listen(0, "127.0.0.1", done));
const modelUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}/v1`;

// ---- the web Worker ------------------------------------------------------------
// Seeding makes dozens of chats at once: lift the new-chat limit for the seed only, so the
// app under test meets the real default limit afterwards.
const limitBefore = {
	minute: process.env.YTIMESY_USER_NEW_CHATS_PER_MINUTE,
	hour: process.env.YTIMESY_USER_NEW_CHATS_PER_HOUR,
};
process.env.YTIMESY_USER_NEW_CHATS_PER_MINUTE = "1000";
process.env.YTIMESY_USER_NEW_CHATS_PER_HOUR = "10000";
const { threads, long, cookie, cookie2, cookieNew, userId } = await seed();
// The seed's chats took new-chat slots (dozens in one minute and hour): the app under test would
// meet "Too many new chats" on its first send. Clear the counter of this throwaway database.
await (await import("../../src/server/adapters/database"))
	.database()
	.query("delete from chat_creation_rate");
for (const [name, value] of [
	["YTIMESY_USER_NEW_CHATS_PER_MINUTE", limitBefore.minute],
	["YTIMESY_USER_NEW_CHATS_PER_HOUR", limitBefore.hour],
] as const) {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}
const built = JSON.parse(
	await readFile(join(dist, "server", "wrangler.json"), "utf8"),
);
for (const key of ["services", "vpc_networks", "artifacts", "send_email"])
	delete built[key];
// With the hub: the web Worker's EXECUTOR service binding (every call it makes to the edge:
// the hub's signed reads and pushes) is a local proxy Worker that fetches the absolute URL
// it is given, i.e. this stack's edge.
const proxyConfig = join(work, "executor-proxy.json");
if (hubHarness) {
	await writeFile(
		join(work, "executor-proxy.mjs"),
		"export default { fetch: (request) => fetch(request) };\n",
	);
	await writeFile(
		proxyConfig,
		JSON.stringify({
			name: "ytimesy-edge-executor-development",
			main: "executor-proxy.mjs",
			compatibility_date: "2026-10-08",
		}),
	);
	built.services = [
		{ binding: "EXECUTOR", service: "ytimesy-edge-executor-development" },
	];
}
const config = join(dist, "server", `wrangler.ademark-${port}.json`);
await writeFile(config, JSON.stringify(built));
const envFile = join(work, "worker.env");
// Only the seeded first user is on the local-only rollout (the edge in this process and the Worker both read it).
const localOnlyUsers =
	values["local-only"] && values["local-only-for"] === "first-user"
		? userId
		: null;
if (localOnlyUsers) process.env.YTIMESY_LOCAL_ONLY = localOnlyUsers;
const customizationUsers =
	values.customization === "first-user" ? userId : (values.customization ?? "");
await writeFile(
	envFile,
	[
		...workerEnv.filter(
			([key]) => !(localOnlyUsers && key === "YTIMESY_LOCAL_ONLY"),
		),
		...(localOnlyUsers
			? [["YTIMESY_LOCAL_ONLY", localOnlyUsers] as [string, string]]
			: []),
		["YTIMESY_CUSTOMIZATION_USERS", customizationUsers],
		["DATABASE_URL", "hyperdrive"],
	]
		.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
		.join("\n"),
);
const worker: ChildProcess = spawn(
	join(root, "node_modules/.bin/wrangler"),
	[
		"dev",
		"--local",
		"-c",
		config,
		...(hubHarness ? ["-c", proxyConfig] : []),
		"--env-file",
		envFile,
		"--port",
		String(port),
		"--ip",
		"127.0.0.1",
		"--inspector-port",
		"0",
		"--show-interactive-dev-session=false",
	],
	{
		cwd: root,
		env: {
			...process.env,
			CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl,
			WRANGLER_SEND_METRICS: "false",
		},
		stdio: ["ignore", "pipe", "pipe"],
	},
);
let log = "";
worker.stdout?.on("data", (c) => {
	log += c;
	appendFileSync(join(out, "worker.log"), c);
});
worker.stderr?.on("data", (c) => {
	log += c;
	appendFileSync(join(out, "worker.log"), c);
});
let up = false;
for (let attempt = 0; attempt < 120 && worker.exitCode === null; attempt++) {
	const status = await fetch(`${origin}/privacy`)
		.then((r) => r.status)
		.catch(() => 0);
	if (status === 200) {
		up = true;
		break;
	}
	await delay(1000);
}
if (!up) {
	worker.kill();
	throw new Error(`Worker did not start.\n${log.slice(-3000)}`);
}
// Warm the Worker so the first measured page is not its cold start.
await fetch(`${origin}/`, {
	headers: { cookie: `better-auth.session_token=${cookie}` },
}).catch(() => undefined);
await writeFile(
	join(out, "stack.json"),
	JSON.stringify({
		origin,
		cookie,
		userId,
		...(cookie2 ? { cookie2 } : {}),
		...(cookieNew ? { cookieNew } : {}),
		modelUrl,
		databaseUrl,
		threads,
		long,
		requestLog,
		pid: process.pid,
		hubUrl: hubHarness?.url,
		hubSecret: hubHarness?.secret,
		workerPid: worker.pid,
	}),
);
if (values.sweep) {
	const { expireApiTurnLeases } = await import(
		"../../src/server/adapters/api-turns"
	);
	setInterval(() => void expireApiTurnLeases().catch(() => undefined), 10_000);
}
if (values.wake) {
	// This process has no edge to admit jobs to: they go through the database queue and are worked here.
	delete process.env.YTIMESY_BACKGROUND_WORKFLOW_URL;
	const { jobQueue, AGENT_PEER_MESSAGE_QUEUE, AGENT_TASK_EVENT_QUEUE } =
		await import("../../src/server/jobs/queue");
	const { deliverAgentPeerMessage } = await import(
		"../../src/server/services/agent-peer-messaging"
	);
	const { deliverAgentTaskEvents } = await import(
		"../../src/server/services/agent-task-event-delivery"
	);
	const { Effect } = await import("effect");
	const { readFreestyleApiKey } = await import(
		"../../src/server/adapters/freestyle/api-key"
	);
	const { createFreestyleWorkspaceMachines } = await import(
		"../../src/server/adapters/freestyle/workspace-machines"
	);
	const { withEc2Workspaces } = await import(
		"../../src/server/adapters/ec2-workspace/live"
	);
	const machines = withEc2Workspaces(
		createFreestyleWorkspaceMachines(
			await Effect.runPromise(readFreestyleApiKey()),
		),
	);
	const queue = await jobQueue("worker");
	await queue.work(
		AGENT_PEER_MESSAGE_QUEUE,
		{ localConcurrency: 1, pollingIntervalSeconds: 1 },
		async ([job]: { data: never; id: string }[]) => {
			await deliverAgentPeerMessage(
				machines,
				job?.data as never,
				job?.id as string,
			);
		},
	);
	await queue.work(
		AGENT_TASK_EVENT_QUEUE,
		{ localConcurrency: 2, pollingIntervalSeconds: 1 },
		async ([job]: { data: { eventId?: string | null } }[]) => {
			await deliverAgentTaskEvents(machines, job?.data.eventId ?? undefined);
		},
	);
	console.log("WAKE workers on");
}
console.log(`READY ${origin}`);
const stop = () => {
	worker.kill();
	void hubHarness?.dispose();
	edgeServer.close();
	modelServer.close();
	process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await new Promise(() => undefined);
