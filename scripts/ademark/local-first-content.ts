// Real-Electron proof of local-first phase 3 (docs/design/local-first-chats.md,
// sections 3.3 and 3.4): a chat that runs on this computer leaves NO content in
// the server's Postgres.
//
//   node --import tsx scripts/ademark/local-first-content.ts --out <dir> [--mode on|off]
//
// A hidden app starts a new chat on this computer, sends a message carrying a
// unique string (the canary), waits for the answer, sends a follow-up with a
// second canary, then reads the stack's throwaway database:
//   - the chat's metadata row (neutral label, opaque folder, empty items);
//   - the chat's rows in every content table (items, turn messages, receipts,
//     queued messages): zero;
//   - a scan of EVERY row of EVERY table of the public schema for each canary;
//   - the stack's own log (the Worker's output) for each canary.
// The computer's own store is read through the app's bridge: it holds both. With
// --mode off (the control) the same run is made with the app's flag off, and the
// scan must find the canary: that shows the scan can see content.
//
// Needs the stack (stack.ts, with --local-first, the default) and a prepared
// profile (measure.ts --tests setup) in the same --out, and ADEMARK_APP /
// ADEMARK_APP_DIR for the unpackaged app. Own ports (--port, default 48700);
// kills only what it started.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, copyProfile, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		port: { type: "string", default: "48700" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
	requestLog: string;
};
const on = values.mode !== "off";
const port = Number(values.port);
const home = join(out, "home");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
const stamp = Date.now().toString(36);
const CANARY1 = `CANARY-FIRST-${stamp}-q7x`;
const CANARY2 = `CANARY-FOLLOW-${stamp}-m2k`;

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(25);
	}
}
const press = async (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) => {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
};
async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}
async function chooseLocal(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await clickText(c, "[role=option]", "This computer");
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function enter(c: Cdp) {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
}
const answers = (c: Cdp) =>
	c.eval<number>(
		`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1`,
		false,
	);

const results: Record<string, unknown> = { mode: on ? "on" : "off" };
copyProfile(join(out, "profile-base"), join(out, `profile-p3-${values.mode}`));
const app: Launched = launch({
	profile: join(out, `profile-p3-${values.mode}`),
	origin: stack.origin,
	port,
	home,
	modelUrl: stack.modelUrl,
	extraEnv: on
		? {
				YTIMESY_LOCAL_FIRST: "*",
				YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
				YTIMESY_DEV_AUTO_CONFIRM: "1",
				YTIMESY_DEV_HIDE_WINDOW: "1",
			}
		: { YTIMESY_LOCAL_FIRST: "", YTIMESY_DEV_HIDE_WINDOW: "1" },
});
const db = new pg.Client({ connectionString: stack.databaseUrl });
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Runtime.enable");
	const consoleLines: string[] = [];
	c.on("Runtime.consoleAPICalled", (p) => {
		const line = (p.args ?? [])
			.map((a: { value?: unknown; description?: string }) =>
				String(a.value ?? a.description),
			)
			.join(" ");
		if (/local-send|declined|refused|error/i.test(line))
			consoleLines.push(`${p.type} ${line.slice(0, 240)}`);
	});
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	if (on) {
		let open = false;
		for (let i = 0; i < 120 && !open; i++) {
			open = await c
				.eval<boolean>(
					`window.ytimesyDesktop.chats.list().then(r => r.available)`,
				)
				.catch(() => false);
			if (!open) await delay(500);
		}
		results.storeOpen = open;
	}
	await db.connect();
	const knownChats = new Set(
		(await db.query<{ id: string }>("select id from agent_session")).rows.map(
			(r) => r.id,
		),
	);

	// 1. A new chat on this computer, first message with the first canary.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: CANARY1 });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await enter(c);
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]')`,
				6000,
			)
		)
			break;
	}
	results.firstAnswerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	await delay(3000);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;

	// 2. A follow-up with the second canary, once the chat is idle.
	const idle = async () => {
		if (!on) return delay(4000);
		for (let i = 0; i < 1200; i++) {
			const state = await c
				.eval<string>(
					`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
				)
				.catch(() => "error");
			if (state === "idle") return;
			await delay(50);
		}
	};
	await idle();
	const before = await answers(c);
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.eval(`${COMPOSER}.select()`, false);
		await c.send("Input.insertText", { text: CANARY2 });
		await delay(300);
		await enter(c);
		if (
			await waitFor(
				c,
				`document.body.innerText.split(${JSON.stringify(ANSWER)}).length - 1 > ${before}`,
				15_000,
			)
		)
			break;
	}
	results.followUpAnswerShown = (await answers(c)) > before;
	await idle();
	await delay(2500);

	// 3. What the computer holds (through the app's bridge).
	if (on) {
		const held = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)} }).then(p => JSON.stringify(p.items || []))`,
			)
			.catch(() => "");
		results.localStoreHoldsCanary1 = held.includes(CANARY1);
		results.localStoreHoldsCanary2 = held.includes(CANARY2);
		results.localStoreHoldsAnswers = held.split(ANSWER).length - 1;
	}

	results.pageConsole = consoleLines;
	if (on) {
		const list = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => JSON.stringify((r.chats || []).map(x => ({ id: x.id, state: x.state, complete: x.complete, title: x.title }))))`,
			)
			.catch(() => "[]");
		results.localChats = JSON.parse(list);
		const shown: Record<string, string[]> = {};
		for (const entry of results.localChats as { id: string }[]) {
			const itemsText = await c
				.eval<string>(
					`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(entry.id)} }).then(p => JSON.stringify((p.items || []).map(i => i.kind + ': ' + String(i.text || i.message || '').slice(0, 100))))`,
				)
				.catch(() => "[]");
			shown[entry.id] = JSON.parse(itemsText);
		}
		results.localItems = shown;
	}

	// 4. What the server holds.
	const chats = (
		await db.query<Record<string, unknown>>(
			`select id,title,execution_place,content_home,device_folder,turn_status,
			   items,briefing,task_prompt,task_summary,selected_branch,base_branch,working_branch
			 from agent_session where id <> all($1::uuid[])`,
			[[...knownChats]],
		)
	).rows;
	results.newChatRows = chats.map((row) => ({
		...row,
		items:
			JSON.stringify(row.items) === "[]"
				? "[] (empty)"
				: `${(row.items as unknown[]).length} items`,
	}));
	const chat = chats.find((row) => row.id === chatId) ?? chats[0];
	const id = (chat?.id as string) ?? chatId;
	const count = async (sql: string) =>
		Number((await db.query<{ n: string }>(sql, [id])).rows[0]?.n ?? -1);
	results.contentRowsForTheChat = {
		agent_session_item: await count(
			"select count(*) n from agent_session_item where session_id=$1",
		),
		api_turn_message: await count(
			"select count(*) n from api_turn_message m join api_turn t on t.id=m.turn_id where t.session_id=$1",
		),
		api_turn_with_messages_or_items: await count(
			"select count(*) n from api_turn where session_id=$1 and (messages <> '[]'::jsonb or (jsonb_typeof(items)='array' and items <> '[]'::jsonb) or (jsonb_typeof(items)='object' and items <> '{}'::jsonb))",
		),
		agent_task_command_receipt: await count(
			"select count(*) n from agent_task_command_receipt where parent_session_id=$1",
		),
		agent_peer_inbox_with_message: await count(
			"select count(*) n from agent_peer_inbox where recipient_id=$1 and queued_send is not null",
		),
		turns: await count("select count(*) n from api_turn where session_id=$1"),
	};
	results.turnRows = (
		await db.query(
			"select state,executor,content_home,model_id,jsonb_typeof(messages) m,jsonb_typeof(items) i from api_turn where session_id=$1 order by created_at",
			[id],
		)
	).rows;

	// Every row of every table of the public schema, as text, for each canary.
	const tables = (
		await db.query<{ table_name: string }>(
			"select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1",
		)
	).rows.map((r) => r.table_name);
	const hits: Record<string, Record<string, number>> = {};
	let rowsScanned = 0;
	for (const table of tables) {
		const found = (
			await db.query<{ total: string; a: string; b: string }>(
				`select count(*) total,
				   count(*) filter (where to_jsonb(t)::text like $1) a,
				   count(*) filter (where to_jsonb(t)::text like $2) b
				 from public."${table}" t`,
				[`%${CANARY1}%`, `%${CANARY2}%`],
			)
		).rows[0];
		rowsScanned += Number(found?.total ?? 0);
		if (Number(found?.a) || Number(found?.b))
			hits[table] = { canary1: Number(found?.a), canary2: Number(found?.b) };
	}
	results.tablesScanned = tables.length;
	results.rowsScanned = rowsScanned;
	results.tablesHoldingACanary = hits;

	// The stack's own log (the Worker's output) and the model server's requests.
	let log = "";
	try {
		log = readFileSync(join(out, "stack.log"), "utf8");
	} catch {
		// no log file
	}
	results.stackLogHoldsCanary = log.includes(CANARY1) || log.includes(CANARY2);
	const edgeRequests = (() => {
		try {
			return readFileSync(join(out, "edge-requests.jsonl"), "utf8");
		} catch {
			return "";
		}
	})();
	results.edgeRequestLogHoldsCanary =
		edgeRequests.includes(CANARY1) || edgeRequests.includes(CANARY2);
	results.modelServerSawCanary = readFileSync(
		stack.requestLog,
		"utf8",
	).includes(CANARY1);
	const starts = readFileSync(join(out, "edge-log.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { path: string; status?: number });
	results.deviceStartRegistrations = starts.filter(
		(s) => s.path === "device/start",
	).length;
	writeFileSync(
		join(out, `content-proof-${values.mode}.json`),
		JSON.stringify(results, null, 2),
	);
	console.log(JSON.stringify(results, null, 2));
} finally {
	await db.end().catch(() => undefined);
	await app.quit();
}
