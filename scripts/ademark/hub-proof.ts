// Real-Electron proof of local-first phase 4 (the standing hub connection) and
// the sealed-inbox store hook, against the hub test stack (hub-stack.ts: the
// real DeviceHub under wrangler dev --local, a stand-in database, no hosted
// service). The app runs hidden (YTIMESY_DEV_HIDE_WINDOW=1) on its own ports.
//
//   ADEMARK_APP=<electron binary> ADEMARK_APP_DIR=<packages/desktop> \
//   node --import tsx scripts/ademark/hub-proof.ts --out <dir> [--port 48700]
//
// Steps and what each proves:
//   1. launch, pair through the app's own bridge, the hub shows the computer
//      online with its name and published sealing key
//   2. quit; seed one chat into the app's store (the recovery key, written by
//      the app, opens it); queue a sealed message; relaunch
//   3. the sealed message queued while the app was away is pulled at connect,
//      stored, acknowledged (the server's queue empties)
//   4. push-to-claim latency: the hub's push, to the claim request arriving
//   5. a signed live read relayed to the computer: the first read by a viewer
//      is approved (the app's approval step, auto-answered in a driven run),
//      served from the real store; the second is not asked again; a chat the
//      computer does not hold is refused
//   6. a sealed message pushed while the app runs: pulled, stored, acked; the
//      same message id redelivered is not stored twice
//   7. quit; open the app's store and read the messages back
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
import { readLines } from "../../src/domain/device-hub-protocol";
import {
	generateSealingKey,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "../../src/domain/sealed-box";
import {
	CHAT,
	DEVICE,
	USER,
} from "../../src/server/edge/device-hub/test-harness";
import { startHubStack } from "./hub-stack";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48700" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const base = Number(values.port);
const profile = join(out, "profile");
const home = join(out, "home");
fs.mkdirSync(home, { recursive: true });
const recoveryFile = join(out, "recovery.txt");

const results: Record<string, unknown> = {};
const stack = await startHubStack({ edgePort: base + 61, webPort: base + 62 });
const { harness } = stack;
const until = async (check: () => boolean | Promise<boolean>, ms = 30_000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await delay(20);
	}
	return Boolean(await check());
};
const extraEnv = {
	YTIMESY_LOCAL_FIRST: "*",
	YTIMESY_DEV_AUTO_RECOVERY_FILE: recoveryFile,
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	YTIMESY_DEV_HIDE_WINDOW: "1",
};
const accountOf = (identity: string) =>
	accountIdFromIdentity(identity) as string;

async function launchApp(port: number) {
	const app: Launched = launch({
		profile,
		origin: stack.webUrl,
		port,
		home,
		extraEnv,
	});
	const target = await pageTarget(port, 60_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await until(
		() => c.eval<boolean>(`Boolean(window.ytimesyDesktop?.local)`, false),
		30_000,
	);
	return { app, c };
}

let app: Launched | undefined;
try {
	const identity = await harness.identity();
	const account = accountOf(identity);
	results.account = account === USER ? "user-1 (stand-in)" : "?";

	// 1. First launch: pair, online.
	const first = await launchApp(base);
	app = first.app;
	await first.c.eval(
		`window.ytimesyDesktop.local.pair(${JSON.stringify({
			deviceId: DEVICE,
			identity,
			edgeUrl: stack.edgeUrl,
			expiresAt: Date.now() + 86_400_000,
		})})`,
	);
	const pairedAt = Date.now();
	results.onlineAfterPairMs = (await until(
		async () => (await harness.hubState()).online,
	))
		? Date.now() - pairedAt
		: "never";
	const present = await until(() => harness.state.presence.length > 0, 10_000);
	const lastPresence = harness.state.presence.at(-1) as
		| Record<string, unknown>
		| undefined;
	results.presence = present
		? {
				userId: lastPresence?.userId,
				deviceId: lastPresence?.deviceId,
				name: lastPresence?.name,
				platform: lastPresence?.platform,
				publicKeyPublished: Boolean(lastPresence?.publicKey),
			}
		: "none";
	results.hubState = await harness.hubState();
	// The store opens once the runner restarts with its key (flag on).
	results.storeOpen = await until(
		() =>
			first.c.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			),
		60_000,
	);
	// The sealing public key the app published at connect: queue messages to it.
	const publicKey = lastPresence?.publicKey as string;
	if (!publicKey) throw new Error("the app published no sealing key");
	first.c.close();
	await first.app.quit();
	app = undefined;
	results.offlineAfterQuit = await until(
		async () => !(await harness.hubState()).online,
		15_000,
	);

	// 2. Seed a chat into the app's store (closed), queue a sealed message.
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
	{
		const store = ChatStore.open(directory, dataKey);
		const item = (id: string, kind: string, text: string) =>
			({ kind, id, text }) as never;
		store.receiveTurn({
			chatId: CHAT,
			turnId: "t1",
			epoch: "seed",
			fromId: "u1",
			items: [item("u1", "userMessage", "seeded question")],
			messages: [{ role: "user", content: "seeded question" }],
			messagesFrom: 0,
		});
		store.finalizeTurn({
			chatId: CHAT,
			turnId: "t1",
			state: "completed",
			fromId: "u1",
			items: [
				item("u1", "userMessage", "seeded question"),
				item("a1", "agentMessage", "seeded answer"),
			],
		});
		store.close();
	}
	const sealedRow = async (messageId: string, text: string) => ({
		id: crypto.randomUUID(),
		chatId: CHAT,
		messageId,
		sealed: toBase64Url(
			await sealToPublicKey(
				publicKey,
				new TextEncoder().encode(text),
				sealedContext(DEVICE, CHAT, messageId),
			),
		),
		recipientKey: publicKey,
		createdAt: new Date().toISOString(),
	});
	const waiting = await sealedRow("proof-message-1", "sent while away");
	harness.state.inbox = [waiting];
	harness.state.acked.length = 0;
	stack.calls.length = 0;

	// 3. Relaunch: the waiting message is pulled at connect.
	const second = await launchApp(base + 1);
	app = second.app;
	const relaunchedAt = Date.now();
	results.reconnectedMs = (await until(
		async () => (await harness.hubState()).online,
	))
		? Date.now() - relaunchedAt
		: "never";
	results.waitingMessageAcked = await until(
		() => harness.state.acked.includes(waiting.id),
		20_000,
	);
	results.waitingMessageAckedMs = Date.now() - relaunchedAt;
	results.queueAfterConnect = harness.state.inbox.length;

	// 4. Push to claim.
	await until(() => stack.calls.some((x) => x.path.endsWith("/device/claim")));
	await delay(500);
	const claimDelays: number[] = [];
	for (let run = 0; run < 5; run++) {
		const before = stack.calls.filter((x) =>
			x.path.endsWith("/device/claim"),
		).length;
		const sentAt = performance.now();
		const pushed = await harness.notify(DEVICE, "turn");
		const delivered = ((await pushed.json()) as { delivered?: boolean })
			.delivered;
		const got = await until(
			() =>
				stack.calls.filter((x) => x.path.endsWith("/device/claim")).length >
				before,
			5_000,
		);
		const claim = stack.calls
			.filter((x) => x.path.endsWith("/device/claim"))
			.at(before);
		claimDelays.push(
			delivered && got && claim ? Math.round(claim.at - sentAt) : -1,
		);
		await delay(300);
	}
	results.pushToClaimMs = claimDelays;
	results.edgePathsSeen = [...new Set(stack.calls.map((x) => x.path))];

	// 5. Signed live reads.
	const readPage = async (
		extra: { viewerId?: string; chatId?: string } = {},
	) => {
		const startedAt = performance.now();
		const response = await harness.read({
			op: "page",
			args: { turns: 4 },
			...extra,
		});
		const lines: unknown[] = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		return {
			status: response.status,
			ms: Math.round(performance.now() - startedAt),
			lines,
		};
	};
	const accessFile = join(profile, "chats", "read-access.json");
	const logFile = join(profile, "chats", "read-log.jsonl");
	const approvedBefore = fs.existsSync(accessFile)
		? Object.keys(
				JSON.parse(fs.readFileSync(accessFile, "utf8")).approved ?? {},
			)
		: [];
	const firstRead = await readPage({ viewerId: "viewer-proof-1" });
	const approvedAfter = Object.keys(
		JSON.parse(fs.readFileSync(accessFile, "utf8")).approved ?? {},
	);
	const secondRead = await readPage({ viewerId: "viewer-proof-1" });
	const missing = await readPage({
		chatId: "44444444-4444-4444-8444-444444444444",
	});
	const summarize = (read: Awaited<ReturnType<typeof readPage>>) => {
		const result = read.lines.find(
			(l) => (l as { t: string }).t === "result",
		) as { data?: { items?: { id?: string; text?: string }[] } } | undefined;
		return {
			status: read.status,
			ms: read.ms,
			itemCount: result?.data?.items?.length,
			itemKinds: result?.data?.items?.map(
				(i) => (i as { kind?: string }).kind ?? Object.keys(i).join("+"),
			),
			end: read.lines.at(-1),
		};
	};
	results.approvalsBeforeFirstRead = approvedBefore;
	results.approvalsAfterFirstRead = approvedAfter;
	results.firstRead = summarize(firstRead);
	results.secondRead = summarize(secondRead);
	results.unknownChatRead = summarize(missing);
	results.readLog = fs.existsSync(logFile)
		? fs
				.readFileSync(logFile, "utf8")
				.trim()
				.split("\n")
				.map((line) => {
					const entry = JSON.parse(line);
					return `${entry.op} ${entry.outcome} viewer=${entry.viewerId}`;
				})
		: [];

	// 6. A sealed message pushed while the app runs, then a redelivery.
	const live = await sealedRow("proof-message-2", "sent while the app ran");
	harness.state.inbox = [live];
	const pushedAt = performance.now();
	await harness.notify(DEVICE, "inbox");
	results.pushedMessageAcked = await until(
		() => harness.state.acked.includes(live.id),
		10_000,
	);
	results.pushedMessageAckedMs = Math.round(performance.now() - pushedAt);
	const again = { ...live, id: crypto.randomUUID() };
	harness.state.inbox = [again];
	await harness.notify(DEVICE, "inbox");
	results.redeliveryAcked = await until(
		() => harness.state.acked.includes(again.id),
		10_000,
	);
	results.queueAtEnd = harness.state.inbox.length;

	// 7. Quit and read the app's own store back.
	second.c.close();
	await second.app.quit();
	app = undefined;
	const store = ChatStore.open(directory, dataKey);
	results.storedMessages = store
		.inboxMessages()
		.map((m) => `${m.messageId}: ${new TextDecoder().decode(m.plaintext)}`);
	store.close();
	results.dbCalls = harness.state.calls;
} catch (error) {
	results.error = String(error instanceof Error ? error.stack : error);
} finally {
	await app?.quit().catch(() => undefined);
	await stack.stop();
}
console.log(`HUBPROOF ${JSON.stringify(results, null, 2)}`);
fs.writeFileSync(join(out, "hub-proof.json"), JSON.stringify(results, null, 2));
process.exit(results.error ? 1 : 0);
