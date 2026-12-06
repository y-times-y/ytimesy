// Third pass: prompt web refresh of a computer chat (notice + short poll) and the hub state after an app relaunch.
// Based on hub-web.ts (second end-to-end pass, item 1): the desktop app and a REAL browser (headless Chrome, its own
// profile) against the real web Worker and the real DeviceHub (stack.ts --hub, up.sh).
//   node --import tsx scripts/ademark/e2e2/live-notice.ts --out <stack out> [--app-port 49300] [--chrome-port 49310]
// Needs up.sh's output in <out> (stack, app profile in <out>/app, Chrome signed in on --chrome-port).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import type { Cdp } from "../lib";
import {
	attachPort,
	COMPOSER,
	chooseLocal,
	newChat,
	press,
	sendText,
	waitFor,
} from "./drive";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		"app-port": { type: "string", default: "49300" },
		"chrome-port": { type: "string", default: "49310" },
	},
});
const out = resolve(values.out as string);
const appPort = Number(values["app-port"]);
const chromePort = Number(values["chrome-port"]);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
};
const here = import.meta.dirname;
const work = join(out, "app");
const results: Record<string, unknown> = {};
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const one = async (sql: string) => (await db.query(sql)).rows[0];
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

let appPid = Number(readFileSync(join(out, "app.pid"), "utf8").trim());
function stopApp(signal: NodeJS.Signals = "SIGTERM") {
	if (alive(appPid)) process.kill(appPid, signal);
}
async function startApp() {
	appPid = Number(
		execFileSync(
			join(here, "run-app.sh"),
			[work, String(appPort), stack.origin, stack.modelUrl],
			{ encoding: "utf8" },
		).trim(),
	);
	writeFileSync(join(out, "app.pid"), String(appPid));
	for (let i = 0; i < 120; i++) {
		const c = await attachPort(appPort, stack.origin).catch(() => null);
		if (c) {
			if (await waitFor(c, `window.ytimesyDesktop?.chats`, 5000)) return c;
			c.close();
		}
		await delay(500);
	}
	throw new Error("app did not come up");
}
async function hubConnected(want: boolean, ms: number) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if ((await one("select hub_connected h from local_device")).h === want)
			return true;
		await delay(1000);
	}
	return false;
}
async function appChats(c: Cdp) {
	return c.eval<{ id: string; state: string; title: string }[]>(
		`window.ytimesyDesktop.chats.list().then(r => (r.chats||[]).map(x => ({id:x.id,state:x.state,title:x.title})))`,
	);
}
const countIn = (c: Cdp, text: string) =>
	c.eval<number>(
		`document.body.innerText.split(${JSON.stringify(text)}).length - 1`,
	);

const sample = async () => {
	const r = await one(
		"select hub_connected h, extract(epoch from now()-last_seen_at)::float age from local_device",
	);
	return { hub: r.h as boolean, age: Math.round(Number(r.age)) };
};
/** An app relaunch: stop it (signal), start it at once, and watch the database's view of it for `watchMs`. */
async function relaunchRun(signal: NodeJS.Signals, watchMs: number) {
	stopApp(signal);
	for (let i = 0; i < 40 && alive(appPid); i++) await delay(250);
	const at = Date.now();
	appPid = Number(
		execFileSync(
			join(here, "run-app.sh"),
			[work, String(appPort), stack.origin, stack.modelUrl],
			{ encoding: "utf8" },
		).trim(),
	);
	writeFileSync(join(out, "app.pid"), String(appPid));
	let firstTrue: number | null = null;
	let falseAfterTrue = 0;
	let lastFalseAt: number | null = null;
	const marks: Record<string, unknown> = {};
	while (Date.now() - at < watchMs) {
		const s = await sample();
		const t = (Date.now() - at) / 1000;
		if (s.hub && firstTrue === null) firstTrue = t;
		if (firstTrue !== null && !s.hub) {
			falseAfterTrue++;
			lastFalseAt = t;
		}
		for (const m of [5, 30, 60, 95])
			if (t >= m && !(`t${m}` in marks)) marks[`t${m}`] = s;
		await delay(500);
	}
	return {
		signal,
		firstTrueSeconds: firstTrue,
		falseSamplesAfterFirstTrue: falseAfterTrue,
		lastFalseAtSeconds: lastFalseAt,
		marks,
		final: await sample(),
	};
}

// --- 0. the app is up and holds the hub socket
stopApp();
await delay(3000);
const app = await startApp();
results["0 app up, hub connected"] = await hubConnected(true, 60_000);

// --- 1. a chat on this computer, made in the app
await waitFor(app, COMPOSER, 30_000);
await delay(2500);
await newChat(app);
await chooseLocal(app);
const FIRST = `live-notice first ${Date.now().toString(36)}`;
await sendText(app, FIRST);
let chatId = "";
for (let i = 0; i < 120 && !chatId; i++) {
	const found = (await appChats(app)).find(
		(x) => x.state === "idle" && x.title.includes(FIRST),
	);
	chatId = found?.id ?? "";
	await delay(500);
}
results["1 chat made on the computer"] = chatId;

// --- 2. the browser reads it live
const web = await attachPort(chromePort);
await web.send("Network.enable");
let liveReads = 0;
web.on("Network.requestWillBeSent", (p) => {
	if (/local-live\/read/.test(p.request.url)) liveReads++;
});
await web.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
results["2 web shows the computer's chat"] = await waitFor(
	web,
	`document.body.innerText.includes(${JSON.stringify(FIRST)}) && document.body.innerText.includes('Hello there, friend.')`,
	60_000,
);
await waitFor(web, COMPOSER, 20_000);
await delay(3000);

// --- 3. web sends into the existing chat: milliseconds until the page shows the answer (no reload)
const webSends: unknown[] = [];
for (let round = 1; round <= (process.env.SKIP_WEB ? 0 : 3); round++) {
	const before = await countIn(web, "Hello there, friend.");
	const readsBefore = liveReads;
	const text = `web follow-up ${round} ${Date.now().toString(36)}`;
	const t0 = Date.now();
	const sent = await sendText(web, text);
	let shownAt: number | null = null;
	let pulledAt: number | null = null;
	let answeredAt: number | null = null;
	const end = Date.now() + 150_000;
	while (Date.now() < end && shownAt === null) {
		if (
			pulledAt === null &&
			(await one("select count(*)::int n from local_chat_inbox")).n === 0
		)
			pulledAt = Date.now() - t0;
		if (
			answeredAt === null &&
			(await app
				.eval<number>(
					`window.ytimesyDesktop.chats.page({chatId:${JSON.stringify(chatId)}}).then(d => JSON.stringify(d).split('Hello there, friend.').length - 1)`,
				)
				.catch(() => 0)) > before
		)
			answeredAt = Date.now() - t0;
		if ((await countIn(web, "Hello there, friend.")) > before)
			shownAt = Date.now() - t0;
		await delay(100);
	}
	webSends.push({
		round,
		sent,
		pulledMs: pulledAt,
		computerAnsweredMs: answeredAt,
		pageShowsMs: shownAt,
		liveReadsDuring: liveReads - readsBefore,
	});
	await delay(12_000);
}
results["3 web sends"] = webSends;
const idleBefore = liveReads;
if (!process.env.SKIP_WEB) await delay(30_000);
results["3 live reads in 30 s while idle"] = liveReads - idleBefore;

// --- 4. a turn started on the computer while the web page sits idle on the chat
if (!process.env.SKIP_WEB) {
	const before = await countIn(web, "Hello there, friend.");
	const t0 = Date.now();
	const sent = await sendText(
		app,
		`from the computer ${Date.now().toString(36)}`,
	);
	let shown: number | null = null;
	const end = Date.now() + 90_000;
	while (Date.now() < end && shown === null) {
		if ((await countIn(web, "Hello there, friend.")) > before)
			shown = Date.now() - t0;
		await delay(100);
	}
	results["4 computer-started turn: sent in app"] = sent;
	results["4 computer-started turn: page shows answer after ms"] = shown;
}

// --- 5. relaunch: the database's view of the computer
app.close();
const relaunches: unknown[] = [];
relaunches.push(await relaunchRun("SIGTERM", 100_000));
relaunches.push(await relaunchRun("SIGTERM", 100_000));
relaunches.push(await relaunchRun("SIGKILL", 100_000));
results["5 relaunches (quick, right after stop)"] = relaunches;

console.log(JSON.stringify(results, null, 1));
writeFileSync(
	join(out, "live-notice-results.json"),
	JSON.stringify(results, null, 1),
);
await db.end();
process.exit(0);
