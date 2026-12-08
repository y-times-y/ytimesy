// Real-Electron proof that a message sent from the web or a phone to a chat on
// a computer becomes a turn there, and that the answer is read back live
// (local-first phases 3 to 5). The app runs hidden (YTIMESY_DEV_HIDE_WINDOW=1)
// on its own ports against the hub test stack (hub-stack.ts: the real
// DeviceHub under wrangler dev --local, the real device API routes over an
// in-memory turn table, no hosted service) and a scripted model.
//
// The web side is the real code: the browser's data source
// (src/features/sessions/web-live-source.ts) with its fetch pointed at the
// real service functions (sendToLocalChat, liveRead), which seal to the app's
// published key and sign reads through the real hub.
//
//   ADEMARK_APP=<electron binary> ADEMARK_APP_DIR=<packages/desktop> \
//   node --import tsx scripts/ademark/hub-inbox-proof.ts --out <dir> [--port 48720]
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	open,
	parseRecoveryKey,
} from "../../packages/desktop/src/local/store-chats/crypto";
import {
	accountIdFromIdentity,
	storeDirectory,
} from "../../packages/desktop/src/local/store-chats/setup";
import { ChatStore } from "../../packages/desktop/src/local/store-chats/store";
import { toBase64Url } from "../../src/domain/sealed-box";
import { createWebLiveSource } from "../../src/features/sessions/web-live-source";
import { DEVICE, USER } from "../../src/server/edge/device-hub/test-harness";
import {
	type LiveReadDeps,
	liveRead,
	type SendDeps,
	sendToLocalChat,
} from "../../src/server/services/local-live-read";
import { startHubStack } from "./hub-stack";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48720" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const base = Number(values.port);
const profile = join(out, "profile");
const home = join(out, "home");
const repo = join(home, "code", "parser");
fs.mkdirSync(repo, { recursive: true });
const git = (...args: string[]) =>
	execFileSync("git", args, {
		cwd: repo,
		stdio: "ignore",
		env: {
			...process.env,
			HOME: home,
			GIT_AUTHOR_NAME: "A",
			GIT_AUTHOR_EMAIL: "a@b.c",
			GIT_COMMITTER_NAME: "A",
			GIT_COMMITTER_EMAIL: "a@b.c",
		},
	});
git("init", "--quiet", "-b", "main");
fs.writeFileSync(join(repo, "README.md"), "# parser\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");
const recoveryFile = join(out, "recovery.txt");

const results: Record<string, unknown> = {};
const model = await startScriptedModel({
	toolCall: {
		needle: "MOVE-PLAN",
		name: "move_to_cloud",
		input: { action: "plan" },
	},
});
const stack = await startHubStack({
	edgePort: base + 61,
	webPort: base + 62,
	turns: { deviceId: DEVICE },
});
const { harness } = stack;
const until = async (check: () => boolean | Promise<boolean>, ms = 30_000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await delay(25);
	}
	return Boolean(await check());
};
const extraEnv = {
	YTIMESY_LOCAL_FIRST: "*",
	YTIMESY_DEV_AUTO_RECOVERY_FILE: recoveryFile,
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	YTIMESY_DEV_HIDE_WINDOW: "1",
};
let launches = 0;
async function launchApp() {
	const app: Launched = launch({
		profile,
		origin: stack.webUrl,
		port: base + launches++,
		home,
		modelUrl: model.url,
		extraEnv,
	});
	const target = await pageTarget(app.port, 60_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await until(
		() => c.eval<boolean>(`Boolean(window.ytimesyDesktop?.local)`, false),
		30_000,
	);
	return { app, c };
}

// ---- the web side ----------------------------------------------------------------
const world = {
	remoteStarts: true,
	online: () => harness.hubState().then((state) => state.online),
	publicKey: "",
	onlineNow: false,
};
const inboxRows: string[] = [];
const readDeps = (): LiveReadDeps => ({
	enabled: () => true,
	placement: async (_user, chat) => ({
		place: "device" as const,
		deviceId: DEVICE,
		folder: chat ? "folder" : null,
	}),
	device: async () => ({
		remoteReads: true,
		online: world.onlineNow,
		publicKey: world.publicKey,
	}),
	edgeKeys: () => ({ privateKey: harness.keys.privateKey }),
	delivery: () => ({ url: harness.url, secret: harness.secret }),
	fetch: (url, init) => fetch(url, init),
	now: Date.now,
});
const sendDeps = (): SendDeps => ({
	...readDeps(),
	remoteStarts: async () => world.remoteStarts,
	enqueue: async (input) => {
		const duplicate = inboxRows.includes(`${input.chatId}:${input.messageId}`);
		inboxRows.push(`${input.chatId}:${input.messageId}`);
		harness.state.inbox.push({
			id: crypto.randomUUID(),
			chatId: input.chatId,
			messageId: input.messageId,
			sealed: toBase64Url(input.sealed),
			recipientKey: input.recipientKey,
			createdAt: new Date().toISOString(),
		} as never);
		return duplicate ? "duplicate" : "queued";
	},
	push: async (deviceId, why) => {
		const answer = await harness.notify(deviceId, why);
		return (
			((await answer.json()) as { delivered?: boolean }).delivered === true
		);
	},
});
const notices: string[] = [];
const webFetch = (async (url: string, init: RequestInit) => {
	const body = JSON.parse(String(init.body));
	if (url.endsWith("/read"))
		return liveRead(
			{
				userId: USER,
				sessionId: body.sessionId,
				op: body.op,
				args: body.args,
				viewer: { id: "viewer-proof-1", label: "Safari on iPhone" },
			},
			readDeps(),
		);
	return sendToLocalChat(
		{
			userId: USER,
			sessionId: body.sessionId,
			messageId: body.messageId,
			payload: body.payload,
		},
		sendDeps(),
	);
}) as typeof fetch;
const unreachable = async () => {
	throw new Error("the server holds no content of a computer's chat");
};
const MODEL_ROUTE = "local/anthropic/claude-sonnet-5-5";
const web = createWebLiveSource({
	server: {
		delta: unreachable,
		session: unreachable,
		older: unreachable,
		detail: unreachable,
		queued: async () => [],
	} as never,
	options: { fetch: webFetch, notify: (event) => notices.push(event) },
});
const accountOf = (identity: string) =>
	accountIdFromIdentity(identity) as string;

type Item = { id: string; kind: string; text?: string; queued?: boolean };
const webItems = async (chat: string) =>
	(
		(await web.source.session({ sessionId: chat })) as unknown as {
			items: Item[];
		}
	).items;
const answers = (items: Item[]) =>
	items.filter((item) => item.kind === "agentMessage").map((item) => item.text);

let app: Launched | undefined;
try {
	const identity = await harness.identity();
	const account = accountOf(identity);

	// 1. First launch (the folder is already in the app's saved list): pair, give it a model key.
	fs.mkdirSync(profile, { recursive: true });
	fs.writeFileSync(
		join(profile, "local-chats.json"),
		JSON.stringify({ version: 1, folders: [repo] }),
		{ mode: 0o600 },
	);
	const first = await launchApp();
	app = first.app;
	results.pairResult = await first.c.eval(
		`window.ytimesyDesktop.local.pair(${JSON.stringify({
			deviceId: DEVICE,
			identity,
			edgeUrl: stack.edgeUrl,
			expiresAt: Date.now() + 86_400_000,
		})})`,
	);
	await first.c.eval(
		`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
	);
	await until(async () => (await harness.hubState()).online);
	await until(async () => (await harness.hubState()).online);
	await until(
		() =>
			harness.state.presence.some(
				(row) => (row as { publicKey?: string }).publicKey,
			),
		30_000,
	);
	world.publicKey = (
		harness.state.presence.find(
			(row) => (row as { publicKey?: string }).publicKey,
		) as { publicKey?: string } | undefined
	)?.publicKey as string;
	world.onlineNow = true;
	results.publicKeyPublished = Boolean(world.publicKey);
	results.diagnostics = {
		status: await first.c.eval(`window.ytimesyDesktop.local.status()`),
		list: await first.c.eval(`window.ytimesyDesktop.chats.list()`),
		presence: harness.state.presence.length,
	};
	await until(
		() =>
			first.c.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			),
		60_000,
	);

	// 2. A chat on the computer, begun on the computer (the page's own send).
	const CHAT = crypto.randomUUID();
	const started = await first.c.eval<{ started?: boolean; reason?: string }>(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({
			chatId: CHAT,
			newChat: { projectId: crypto.randomUUID(), folder: repo },
			text: "first from the computer",
			modelId: MODEL_ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: crypto.randomUUID(),
		})})`,
	);
	results.firstSend = started;
	const chatState = () =>
		first.c.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => r.chats.find(c => c.id === ${JSON.stringify(CHAT)})?.state ?? 'none')`,
		);
	results.firstTurnCompleted = await until(
		async () => (await chatState()) === "completed",
		30_000,
	);
	web.live.note(CHAT, {
		agentSessionId: CHAT,
		connection: { status: "connected" },
		models: [],
		listedModelId: MODEL_ROUTE,
		canSend: true,
		snapshotAvailable: false,
		workspaceId: null,
		blockedListedModelIds: [],
	});

	// 3. The web reads it live (the first read from this viewer is approved on the computer).
	const accessFile = join(profile, "chats", "read-access.json");
	const approvalsBefore = fs.existsSync(accessFile);
	const readAt = performance.now();
	const firstView = await webItems(CHAT);
	results.webFirstRead = {
		ms: Math.round(performance.now() - readAt),
		items: firstView.map((item) =>
			item.kind === "error"
				? JSON.stringify(item).slice(0, 400)
				: `${item.kind}:${item.text ?? ""}`,
		),
		fakeCalls: stack.fake?.calls.slice(-15),
		started: stack.fake?.state.started.length,
		approvalFileBefore: approvalsBefore,
		approved: fs.existsSync(accessFile)
			? Object.keys(
					JSON.parse(fs.readFileSync(accessFile, "utf8")).approved ?? {},
				).length
			: 0,
	};

	const webTurn = async (text: string, id: string) => {
		const sentAt = performance.now();
		const answer = (await web.source.send({
			chatId: CHAT,
			harnessId: "api",
			text,
			modelId: MODEL_ROUTE,
			messageId: id,
		})) as { view?: { items: Item[] }; refused?: string; declined?: string };
		const shown = answer.view?.items.find((item) => item.id === id);
		const ok = await until(
			async () => answers(await webItems(CHAT)).includes(`Echo: ${text}`),
			30_000,
		);
		return {
			refused: answer.refused,
			declined: answer.declined,
			shownWaitingAtOnce: shown?.queued === true,
			answeredMs: ok ? Math.round(performance.now() - sentAt) : "never",
		};
	};

	// 4. One message from the web becomes a turn, an answer, and a live read.
	results.webOne = await webTurn("web one", crypto.randomUUID());
	results.registeredWithServer = stack.fake?.state.started.length;
	results.registeredContentFree = stack.fake?.state.started.every(
		(request) => (request as { contentFree?: boolean }).contentFree === true,
	);
	const afterOne = await webItems(CHAT);
	results.webOneItems = afterOne.map(
		(item) => `${item.kind}:${item.text ?? ""}`,
	);

	// 5. Several at once keep their order; a redelivery is stored once and starts nothing.
	const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
	const texts = ["web two", "web three", "web four"];
	for (let n = 0; n < 3; n++)
		await web.source.send({
			chatId: CHAT,
			harnessId: "api",
			text: texts[n] as string,
			modelId: MODEL_ROUTE,
			messageId: ids[n] as string,
		});
	results.threeAnswered = await until(async () => {
		const items = await webItems(CHAT);
		return texts.every((text) => answers(items).includes(`Echo: ${text}`));
	}, 60_000);
	const settled = await webItems(CHAT);
	results.userOrder = settled
		.filter((item) => item.kind === "userMessage")
		.map((item) => item.text);
	results.modelSawInOrder = model.requests
		.filter((request) => !request.sawToolResult)
		.map((request) => request.lastUser)
		.filter((text) => text.startsWith("web "));
	const requestsBefore = model.requests.length;
	// Redelivery of message 2 under a new queue row (a lost ack).
	await sendToLocalChat(
		{
			userId: USER,
			sessionId: CHAT,
			messageId: ids[0] as string,
			payload: { v: 1, text: "web two", modelId: MODEL_ROUTE },
		},
		sendDeps(),
	);
	await delay(2_500);
	const afterRedelivery = await webItems(CHAT);
	results.redelivery = {
		modelRequestsAdded: model.requests.length - requestsBefore,
		copiesOfMessage: afterRedelivery.filter((item) => item.id === ids[0])
			.length,
		inboxRowsLeft: harness.state.inbox.length,
	};

	// 6. Refused by the computer's remote-starts setting: nothing is sent.
	world.remoteStarts = false;
	const refusedBefore = harness.state.inbox.length;
	const requestsBeforeRefusal = model.requests.length;
	const refused = (await web.source.send({
		chatId: CHAT,
		harnessId: "api",
		text: "refused text",
		modelId: MODEL_ROUTE,
		messageId: crypto.randomUUID(),
	})) as { refused?: string };
	await delay(1_000);
	results.remoteStartsOff = {
		pageSays: refused.refused,
		queuedAnything: harness.state.inbox.length - refusedBefore,
		modelRequestsAdded: model.requests.length - requestsBeforeRefusal,
	};
	world.remoteStarts = true;

	// 7. move_to_cloud, asked from the web: the tool is there in a turn that arrived this way.
	await web.source.send({
		chatId: CHAT,
		harnessId: "api",
		text: "MOVE-PLAN please plan moving this chat to the cloud",
		modelId: MODEL_ROUTE,
		messageId: crypto.randomUUID(),
	});
	results.moveToCloudPlanCalledFromWeb = await until(
		() => model.requests.some((request) => request.tool === "move_to_cloud"),
		30_000,
	);
	results.moveToCloudToolResultSeen = await until(
		() =>
			model.requests.some(
				(request) =>
					request.sawToolResult && request.lastUser.includes("MOVE-PLAN"),
			),
		30_000,
	);
	await until(async () => (await chatState()) === "completed", 30_000);

	// 8. The computer is off: the message waits sealed; the page says so; it is taken at connect.
	first.c.close();
	await first.app.quit();
	app = undefined;
	results.offlineAfterQuit = await until(
		async () => !(await harness.hubState()).online,
		15_000,
	);
	world.onlineNow = false;
	harness.state.acked.length = 0;
	const offlineId = crypto.randomUUID();
	const offlineAnswer = (await web.source.send({
		chatId: CHAT,
		harnessId: "api",
		text: "while away",
		modelId: MODEL_ROUTE,
		messageId: offlineId,
	})) as { view?: { items: Item[] }; refused?: string; declined?: string };
	results.whileOffline = {
		pageNotices: [...notices],
		refused: offlineAnswer.refused,
		declined: offlineAnswer.declined,
		shownWaiting: offlineAnswer.view?.items.at(-1)?.queued === true,
		waitingInServerQueue: harness.state.inbox.length,
	};
	const requestsOffline = model.requests.length;
	const second = await launchApp();
	app = second.app;
	results.pairedAfterRestart = await second.c.eval<boolean>(
		`window.ytimesyDesktop.local.status().then(s => s.paired)`,
	);
	if (!results.pairedAfterRestart)
		await second.c.eval(
			`window.ytimesyDesktop.local.pair(${JSON.stringify({
				deviceId: DEVICE,
				identity,
				edgeUrl: stack.edgeUrl,
				expiresAt: Date.now() + 86_400_000,
			})})`,
		);
	world.onlineNow = true;
	results.takenAtConnect = await until(
		async () => answers(await webItems(CHAT)).includes("Echo: while away"),
		60_000,
	);
	results.afterReconnect = {
		modelRequestsAdded: model.requests.length - requestsOffline,
		serverQueueEmpty: harness.state.inbox.length === 0,
		acked: harness.state.acked.length,
	};

	// 9. The read log (who, what, when; no content), then the store read back.
	const logFile = join(profile, "chats", "read-log.jsonl");
	results.readLogEntries = fs.existsSync(logFile)
		? fs.readFileSync(logFile, "utf8").trim().split("\n").length
		: 0;
	second.c.close();
	await second.app.quit();
	app = undefined;
	const directory = storeDirectory(profile, account);
	const recoveryText = fs.readFileSync(recoveryFile, "utf8");
	const found =
		/YTY1(?:-[A-Za-z2-7]{1,4})+/.exec(recoveryText)?.[0] ?? recoveryText;
	const keys = JSON.parse(
		fs.readFileSync(join(directory, "keys.json"), "utf8"),
	) as { recoveryWrap: string };
	const dataKey = open(
		parseRecoveryKey(found),
		Buffer.from(keys.recoveryWrap, "base64"),
		"recovery-wrap",
	);
	const store = ChatStore.open(directory, dataKey);
	const stored = store.items(CHAT).map((entry) => {
		const item = entry.item as { kind: string; text?: string };
		return `${item.kind}:${item.text ?? ""}`.slice(0, 60);
	});
	results.storeItems = stored;
	results.storeInboxLeft = store.inboxMessages().length;
	results.storeQueueLeft = store.queueList(CHAT).length;
	store.close();
	results.modelRequests = model.requests.map(
		(request) =>
			request.lastUser.slice(0, 40) +
			(request.tool ? ` [tool ${request.tool}]` : ""),
	);
} catch (error) {
	results.error = String(error instanceof Error ? error.stack : error);
} finally {
	await app?.quit().catch(() => undefined);
	await model.stop();
	await stack.stop();
}
console.log(`HUBINBOXPROOF ${JSON.stringify(results, null, 2)}`);
fs.writeFileSync(
	join(out, "hub-inbox-proof.json"),
	JSON.stringify(results, null, 2),
);
process.exit(results.error ? 1 : 0);
