// Second end-to-end pass, item 1: the desktop app and a REAL browser (headless Chrome, its own
// profile) against the real web Worker and the real DeviceHub (stack.ts --hub, up.sh).
//   node --import tsx scripts/ademark/e2e2/hub-web.ts --out <stack out> [--app-port 49300] [--chrome-port 49310]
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

// --- 0. the app is up and holds the hub socket
stopApp();
await delay(3000);
let app = await startApp();
results["0 app up, hub connected"] = await hubConnected(true, 60_000);

// --- 1. a chat on this computer, made in the app
await waitFor(app, COMPOSER, 30_000);
await delay(2500);
await newChat(app);
await chooseLocal(app);
const FIRST = `hub-web first ${Date.now().toString(36)}`;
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
const row = await one(
	`select execution_place, content_home, (select count(*)::int from agent_session_item i where i.session_id=s.id) items from agent_session s where id='${chatId}'`,
);
results["1 server row (content-free)"] = row;

// --- 2. the browser reads it live
const web = await attachPort(chromePort);
await web.send("Network.enable");
const net: { url: string; status?: number; body?: string }[] = [];
const ids = new Map<string, number>();
web.on("Network.requestWillBeSent", (p) => {
	if (/local-live/.test(p.request.url)) {
		ids.set(p.requestId, net.length);
		net.push({
			url: `${p.request.url} ${p.request.postData ?? ""}`.slice(0, 200),
		});
	}
});
web.on("Network.responseReceived", (p) => {
	const i = ids.get(p.requestId);
	if (i !== undefined)
		(net[i] as { status?: number }).status = p.response.status;
});
web.on("Network.loadingFinished", async (p) => {
	const i = ids.get(p.requestId);
	if (i === undefined) return;
	const b = await web
		.send("Network.getResponseBody", { requestId: p.requestId })
		.catch(() => null);
	if (b && (net[i]?.url ?? "").includes("/send"))
		(net[i] as { body?: string }).body = String(b.body).slice(0, 200);
});
await web.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
results["2 web shows the computer's chat (live read)"] = await waitFor(
	web,
	`document.body.innerText.includes(${JSON.stringify(FIRST)}) && document.body.innerText.includes('Hello there, friend.')`,
	60_000,
);
results["2 live read calls"] = net
	.filter((n) => n.url.includes("/read"))
	.map((n) => n.status);

// --- 3. follow-up from the browser into an existing computer chat (remote starts OFF: allowed)
results["3 remote starts setting"] = (
	await one("select remote_starts r from local_device")
).r;
await waitFor(web, COMPOSER, 20_000);
const before = await countIn(web, "Hello there, friend.");
results["3 web composer sent"] = await sendText(web, "follow-up from the web");
const sentAtMs = Date.now();
results["3 web answer arrives"] = await waitFor(
	web,
	`document.body.innerText.split('Hello there, friend.').length - 1 > ${before}`,
	150_000,
);
results["3 seconds until the web page shows the answer"] = Math.round(
	(Date.now() - sentAtMs) / 1000,
);
results["3 send call"] = net
	.filter((n) => n.url.includes("/send"))
	.map((n) => ({ status: n.status, body: n.body }));
results["3 computer's own copy has the follow-up"] = await app
	.eval<boolean>(
		`window.ytimesyDesktop.chats.page({chatId:${JSON.stringify(chatId)}}).then(d => JSON.stringify(d).includes('follow-up from the web'))`,
	)
	.catch((e) => String(e));
results["3 server stays content-free"] = (
	await one(
		`select count(*)::int n from agent_session_item where session_id='${chatId}'`,
	)
).n;

// --- 4. computer offline: quit the app, send from the browser
app.close();
stopApp("SIGTERM");
for (let i = 0; i < 30 && alive(appPid); i++) await delay(500);
results["4 app quit"] = !alive(appPid);
results["4 hub marks it offline"] = await hubConnected(false, 150_000);
const netBefore = net.length;
results["4 web composer sent while offline"] = await sendText(
	web,
	"sent while the computer is off",
);
await delay(2500);
results["4 offline notice shown"] = await web.eval<string>(
	`(document.body.innerText.match(/This computer is offline[^\\n]*\\n?[^\\n]*/) || [''])[0]`,
);
results["4 send call"] = net
	.slice(netBefore)
	.filter((n) => n.url.includes("/send"))
	.map((n) => ({ status: n.status, body: n.body }));
results["4 sealed message waiting (inbox rows)"] = (
	await one("select count(*)::int n from local_chat_inbox")
).n;
results["4 shown as waiting"] = await web.eval<boolean>(
	`document.body.innerText.includes('sent while the computer is off')`,
);

// --- 5. relaunch: pulled, started, answered
app = await startApp();
results["5 hub connected again"] = await hubConnected(true, 90_000);
results["5 inbox drained after relaunch"] = await (async () => {
	for (let i = 0; i < 120; i++) {
		if ((await one("select count(*)::int n from local_chat_inbox")).n === 0)
			return true;
		await delay(1000);
	}
	return false;
})();
results["5 computer's copy has it"] = await (async () => {
	for (let i = 0; i < 90; i++) {
		const ok = await app
			.eval<boolean>(
				`window.ytimesyDesktop.chats.page({chatId:${JSON.stringify(chatId)}}).then(d => JSON.stringify(d).includes('sent while the computer is off'))`,
			)
			.catch(() => false);
		if (ok) return true;
		await delay(1000);
	}
	return false;
})();
results["5 turn answered (chat idle with 3 answers)"] = await (async () => {
	for (let i = 0; i < 90; i++) {
		const n = await app
			.eval<number>(
				`window.ytimesyDesktop.chats.page({chatId:${JSON.stringify(chatId)}}).then(d => JSON.stringify(d).split('Hello there, friend.').length - 1)`,
			)
			.catch(() => 0);
		if (n >= 3) return n;
		await delay(1000);
	}
	return false;
})();
await web.send("Page.reload");
results["5 web shows the answer after relaunch"] = await waitFor(
	web,
	`document.body.innerText.split('Hello there, friend.').length - 1 >= 3`,
	60_000,
);

// --- 6. a new chat from the web is refused (remote starts off)
await newChat(web);
await delay(2500);
await web.eval(
	`document.querySelector('[data-kind=where-it-runs] button')?.click()`,
	false,
);
await delay(800);
results["6 computer choice in web composer"] = await web.eval(
	`[...document.querySelectorAll('[role=option]')].map(e => ({text: e.textContent.trim(), disabled: e.hasAttribute('disabled'), title: e.getAttribute('title')}))`,
);
await press(web, { key: "Escape", code: "Escape", vk: 27 });
// And the endpoint itself: a send never creates a chat.
const fresh = "00000000-0000-4000-8000-00000000abcd";
results["6 send to a chat that does not exist"] = await web.eval(
	`fetch('/api/local-live/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:${JSON.stringify(fresh)},messageId:'msg-e2e2-new',payload:{text:'new chat from the web'}})}).then(async r => r.status + ' ' + await r.text())`,
);

// --- 7. fork from the web is refused
await web.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
await waitFor(
	web,
	`document.body.innerText.includes(${JSON.stringify(FIRST)})`,
	60_000,
);
await delay(1500);
results["7 recovery buttons on the web chat"] = await web.eval<number>(
	`document.querySelectorAll('.conversation-recovery-trigger').length`,
);
const forked = await web.eval<string>(
	`(async () => { const t = document.querySelector('.conversation-recovery-trigger'); if (!t) return 'no fork button'; t.click(); await new Promise(r => setTimeout(r, 600)); const item = [...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.includes('Fork conversation')); if (!item) return 'no fork item'; item.click(); await new Promise(r => setTimeout(r, 4000)); const alert = document.querySelector('.conversation-recovery [role=alert], [data-error] [role=alert], .recovery-alert'); return alert ? alert.textContent : 'no alert; sessions=' + document.body.innerText.slice(0, 80) })()`,
);
results["7 fork from the web"] = forked;
results["7 chats on the server after"] = (
	await one(
		"select count(*)::int n from agent_session where execution_place='device'",
	)
).n;

console.log(JSON.stringify(results, null, 1));
writeFileSync(
	join(out, "hub-web-results.json"),
	JSON.stringify(results, null, 1),
);
await db.end();
process.exit(0);
