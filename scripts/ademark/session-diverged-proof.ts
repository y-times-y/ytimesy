// The real desktop app on a session that went two ways: imported here, continued here, and continued in its
// own tool. SYNTHETIC sessions only (hidden window, throwaway profile and database, a fixture HOME; never your
// real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-diverged-proof.ts --out <dir> [--port 49030]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Steps:
//   1  the first import is clicked: three sessions become chats
//   2  one chat is continued here (one message, answered by the scripted model)
//   3  its original grows: "Continue a session" shows the quiet line on that row only
//   4  "Import as new chat": a second chat with the newer history; the first chat is byte-for-byte what it was
//   5  the row no longer says newer; an ordinary row still opens its existing chat
//   6  the original grows again: the sync refreshes the untouched second chat in place (no third chat)
//   7  the app quits and starts again: both chats are there, unchanged
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { importedChatId } from "../../packages/desktop/src/local/agent-session-import";
import { opaqueSessionId } from "../../packages/desktop/src/local/agent-sessions";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49030" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const shots = join(out, "shots-diverged");
mkdirSync(shots, { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const DIALOG = `document.querySelector('[role=dialog]')`;
const SESSIONS = `document.querySelector('.agent-session-dialog')`;
const API = "window.ytimesyDesktop.local.agentSessions";

// ---- the fixture: three sessions in one folder
const fixture = createAgentFixtureHome();
const cwd = join(fixture.home, "..", "code", "widgets-api");
mkdirSync(cwd, { recursive: true });
try {
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
	writeFileSync(join(cwd, "README.md"), "# widgets-api\n");
	execFileSync("git", ["add", "."], { cwd });
	execFileSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"commit",
			"-q",
			"-m",
			"init",
		],
		{ cwd },
	);
} catch {
	// the folder stays a plain folder
}
const stamp = (t: number) =>
	new Date(Date.UTC(2026, 10, 1, 0, 0, t)).toISOString();
function records(id: string, title: string, from: number, turns: number) {
	const envelope = (extra: object) => ({
		cwd,
		sessionId: id,
		version: "2.1.296",
		gitBranch: "main",
		isSidechain: false,
		userType: "external",
		entrypoint: "cli",
		...extra,
	});
	const list: object[] = [];
	for (let t = from; t < from + turns; t++) {
		list.push(
			envelope({
				type: "user",
				message: {
					role: "user",
					content: t === 0 ? title : `Original follow-up ${t} on ${title}`,
				},
				timestamp: stamp(t * 2),
			}),
		);
		list.push(
			envelope({
				type: "assistant",
				message: {
					id: `m${t}`,
					model: "claude-test-1",
					role: "assistant",
					content: [{ type: "text", text: `Original answer ${t}.` }],
				},
				timestamp: stamp(t * 2 + 1),
			}),
		);
	}
	return list;
}
const TITLES = [
	"Diverged fixture about the parser",
	"Plain fixture about the cache",
	"Quiet fixture about the router",
];
const files = TITLES.map((title, n) => {
	const id = `div-${n}`;
	const file = claudeFile(fixture.home, cwd, id);
	writeJsonl(file, records(id, title, 0, 3));
	setMtime(file, Date.now() - (n + 1) * 40 * 60_000);
	return { id, file, title };
});
const keyOf = (n: number) =>
	opaqueSessionId({
		tool: "claude",
		id: files[n]?.id as string,
		location: files[n]?.file as string,
	} as Parameters<typeof opaqueSessionId>[0]);
/** The original goes on in its own tool: more turns at the end of its file. */
function grow(n: number, from: number, turns: number) {
	const entry = files[n] as (typeof files)[number];
	appendFileSync(
		entry.file,
		`${records(entry.id, entry.title, from, turns)
			.map((record) => JSON.stringify(record))
			.join("\n")}\n`,
	);
}

// ---- helpers
async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
	}
}
async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
/** The page's own clock says the window is showing (a hidden proof window is never "visible" to the page). */
const VISIBLE_PATCH = `Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return 'visible'; } }); Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return false; } });`;

const profile = join(out, "profile-diverged");
copyProfile(join(out, "profile-base"), profile);
const savedFile = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(savedFile, "utf8"));
saved.folders = [...new Set([...(saved.folders ?? []), fixture.repo, cwd])];
writeFileSync(savedFile, JSON.stringify(saved), { mode: 0o600 });
const port = Number(values.port);
const env = {
	YTIMESY_LOCAL_FIRST: "*",
	YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	YTIMESY_DEV_HIDE_WINDOW: "1",
	YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
};
const notes: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};

async function open(label: string) {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
		extraEnv: env,
	});
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: VISIBLE_PATCH,
	});
	await c.send("Page.reload");
	await c.send("Network.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c
			.send("Fetch.fulfillRequest", {
				requestId: p.requestId,
				responseCode: 200,
				responseHeaders: [{ name: "content-type", value: "application/json" }],
				body: Buffer.from(
					JSON.stringify({
						repositories: [
							{
								installationId: 1,
								repositoryId: 1,
								fullName: "acme/widgets",
								defaultBranch: "main",
							},
						],
						installationUrl:
							"https://github.com/apps/ytimesy/installations/new",
					}),
				).toString("base64"),
			})
			.catch(() => undefined);
	});
	await waitFor(c, COMPOSER, 90_000);
	for (let i = 0; i < 120; i++) {
		const ok = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (ok) break;
		await delay(500);
	}
	console.log(`${label}: app up`);
	return { app, c };
}

type ListedChat = {
	id: string;
	title: string | null;
	imported?: { originalUpdatedAt: number; history?: string };
};
const listChats = (c: Cdp) =>
	c.eval<ListedChat[]>(`window.ytimesyDesktop.chats.list().then(r => r.chats)`);
/** What the store holds of a chat: how many items, and a hash of all of them. */
async function content(c: Cdp, id: string) {
	const answer = (await c
		.eval<{ items?: unknown[] }>(
			`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(id)} })`,
		)
		.catch(() => null)) as { items?: unknown[] } | null;
	const items = answer?.items ?? [];
	const text = JSON.stringify(items);
	return {
		items: items.length,
		hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
		text,
	};
}
const withTitle = (chats: ListedChat[], needle: string) =>
	chats.filter((chat) => chat.title?.includes(needle));

/** "Continue a session", read again: Settings > Coding sessions > Choose sessions, then Refresh. */
async function openSessions(c: Cdp) {
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=import` });
	await waitFor(c, `document.querySelector('.sic-link')`, 40_000);
	await delay(500);
	await c.eval(`document.querySelector('.sic-link').click()`, false);
	await waitFor(c, `${SESSIONS}?.querySelector('.agent-sessions-row')`, 60_000);
	await c.eval(
		`${SESSIONS}.querySelector('button[aria-label="Refresh"]').click()`,
		false,
	);
	await delay(2500);
	await waitFor(c, `${SESSIONS}?.querySelector('.agent-sessions-row')`, 60_000);
}
/** Each row of the dialog: its session, its title, and its quiet line and action (if any). */
const rowsOf = (c: Cdp) =>
	c.eval<
		{
			id: string;
			title: string;
			line: string | null;
			action: string | null;
			slotHeight: number;
		}[]
	>(
		`[...${SESSIONS}.querySelectorAll('.agent-sessions-row')].map((row) => { const slot = row.parentElement; const newer = slot.querySelector('.agent-sessions-newer'); return { id: row.dataset.sessionId, title: row.querySelector('.agent-sessions-title').textContent, line: newer ? newer.querySelector('span').textContent : null, action: newer ? newer.querySelector('button').textContent : null, slotHeight: slot.getBoundingClientRect().height }; })`,
		false,
	);

let { app, c } = await open("first start");
try {
	// ---- 1. the first import
	let shown = await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		30_000,
	);
	if (!shown) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		shown = await waitFor(
			c,
			`${DIALOG}?.textContent.includes('Sessions detected')`,
			30_000,
		);
	}
	await waitFor(c, `${DIALOG}?.querySelector('[data-primary]')`, 60_000);
	const importStart = Date.now();
	await c.eval(`${DIALOG}.querySelector('[data-primary]').click()`, false);
	for (;;) {
		await delay(300);
		const status = await c
			.eval<{ phase: string; loading: number }>(`${API}.importStatus()`)
			.catch(() => null);
		if (
			status &&
			status.phase === "idle" &&
			status.loading === 0 &&
			Date.now() - importStart > 2000
		)
			break;
		if (Date.now() - importStart > 120_000) break;
	}
	await delay(1500);
	const firstId = importedChatId(keyOf(0));
	const plainId = importedChatId(keyOf(1));
	const afterImport = await listChats(c);
	checks.imported =
		afterImport.some((chat) => chat.id === firstId && chat.imported) &&
		afterImport.some((chat) => chat.id === plainId && chat.imported);
	notes.importedChats = afterImport.filter((chat) => chat.imported).length;
	notes.firstItemsAfterImport = (await content(c, firstId)).items;

	// Before anything is continued, no row says newer.
	await openSessions(c);
	const rowsBefore = await rowsOf(c);
	checks.noLineBeforeContinuing = rowsBefore.every((row) => row.line === null);
	await shot(c, "01-list-before");

	// ---- 2. continue the first chat here (one message; the scripted model answers)
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);
	for (let attempt = 0; attempt < 12; attempt++) {
		const there = await c.eval<boolean>(
			`Boolean(document.querySelector('[data-chat-id="${firstId}"] button.sidebar-chat'))`,
			false,
		);
		if (there) break;
		await c.eval(
			`(() => { for (const b of document.querySelectorAll('[aria-expanded="false"], button')) { const t = (b.textContent || '').trim(); if (b.getAttribute('aria-expanded') === 'false' || /^(show|more|older|view)/i.test(t)) b.click(); } })()`,
			false,
		);
		await delay(600);
	}
	await c.eval(
		`document.querySelector('[data-chat-id="${firstId}"] button.sidebar-chat').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="Follow up"]')`,
		60_000,
	);
	await delay(1500);
	const text = "Please carry on from here";
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]') && document.body.innerText.includes(${JSON.stringify(text)})`,
				6000,
			)
		)
			break;
	}
	checks.continuedHereAnswered = await waitFor(
		c,
		`document.body.innerText.includes('Please carry on') && document.body.innerText.includes("Hello there")`,
		60_000,
	);
	await delay(5000);
	const firstBefore = await content(c, firstId);
	notes.firstItemsAfterContinuing = firstBefore.items;
	checks.firstHoldsMyMessage = firstBefore.text.includes(text);
	await shot(c, "02-continued-here");

	// The original has not grown yet: continued, but nothing newer to offer.
	await openSessions(c);
	checks.noLineUntilOriginalGrows = (await rowsOf(c)).every(
		(row) => row.line === null,
	);

	// ---- 3. the original goes on in its own tool
	grow(0, 3, 2);
	await delay(1200);
	await openSessions(c);
	const rowsGrown = await rowsOf(c);
	const grownRow = rowsGrown.find((row) => row.id === keyOf(0));
	notes.rowLine = grownRow?.line ?? null;
	notes.rowAction = grownRow?.action ?? null;
	notes.rowHeights = rowsGrown.map((row) => row.slotHeight);
	checks.lineOnDivergedRow =
		grownRow?.line === "Newer in Claude Code" &&
		grownRow?.action === "Import as new chat";
	checks.lineOnNoOtherRow = rowsGrown
		.filter((row) => row.id !== keyOf(0))
		.every((row) => row.line === null);
	await shot(c, "03-row-says-newer");

	// ---- 4. Import as new chat
	const idsBefore = new Set((await listChats(c)).map((chat) => chat.id));
	await c.eval(
		`${SESSIONS}.querySelector('.agent-sessions-newer-action').click()`,
		false,
	);
	let secondId: string | null = null;
	for (let i = 0; i < 150 && !secondId; i++) {
		await delay(200);
		secondId =
			(await listChats(c)).find((chat) => !idsBefore.has(chat.id))?.id ?? null;
	}
	checks.secondChatMade = Boolean(secondId) && secondId !== firstId;
	await waitFor(c, `!${SESSIONS}`, 20_000);
	await delay(3000);
	notes.openedPath = await c.eval<string>(`location.pathname`, false);
	checks.secondChatOpened = Boolean(
		secondId && String(notes.openedPath).includes(secondId),
	);
	await shot(c, "04-second-chat-open");
	const second = secondId ? await content(c, secondId) : null;
	notes.secondItems = second?.items ?? -1;
	checks.secondHasNewerHistory = Boolean(
		second?.text.includes("Original follow-up 4") &&
			second.text.includes("Original answer 4"),
	);
	checks.secondHasNoneOfMyMessage = Boolean(
		second && !second.text.includes(text),
	);
	const firstAfter = await content(c, firstId);
	checks.firstUnchanged =
		firstAfter.hash === firstBefore.hash &&
		firstAfter.items === firstBefore.items;
	const sameTitle = withTitle(await listChats(c), "Diverged fixture");
	notes.chatsWithTheTitle = sameTitle.length;
	checks.sameTitleTwoChats = sameTitle.length === 2;

	// ---- 5. the row is quiet again; an ordinary row opens its existing chat
	await openSessions(c);
	const rowsAfter = await rowsOf(c);
	checks.rowQuietAfterImport = rowsAfter.every((row) => row.line === null);
	await shot(c, "05-row-quiet-again");
	const countBeforePlain = (await listChats(c)).length;
	await c.eval(
		`${SESSIONS}.querySelector('.agent-sessions-row[data-session-id="${keyOf(1)}"]').click()`,
		false,
	);
	await waitFor(c, `!${SESSIONS}`, 20_000);
	await delay(2500);
	checks.plainRowOpensItsExistingChat =
		String(await c.eval<string>(`location.pathname`, false)).includes(
			plainId,
		) && (await listChats(c)).length === countBeforePlain;

	// ---- 6. the original grows again: the untouched second chat follows it in place
	grow(0, 5, 1);
	await delay(21_000);
	notes.syncStatus = await c.eval(`${API}.syncStatus()`);
	notes.syncNudge = await c.eval(`${API}.syncNudge('focus', true)`);
	let refreshed = false;
	for (let i = 0; i < 60 && !refreshed && secondId; i++) {
		await delay(500);
		refreshed = (await content(c, secondId)).text.includes(
			"Original follow-up 5",
		);
	}
	checks.untouchedSecondChatFollowsOriginal = refreshed;
	notes.secondItemsAfterSync = secondId
		? (await content(c, secondId)).items
		: -1;
	checks.noThirdChat =
		withTitle(await listChats(c), "Diverged fixture").length === 2;
	checks.firstStillUnchangedAfterSync =
		(await content(c, firstId)).hash === firstBefore.hash;
	await openSessions(c);
	checks.rowQuietWhileSecondIsUntouched = (await rowsOf(c)).every(
		(row) => row.line === null,
	);
	const secondBeforeQuit = secondId ? await content(c, secondId) : null;

	// ---- 7. quit and start again
	c.close();
	await app.quit();
	({ app, c } = await open("second start"));
	await delay(3000);
	const afterRestart = await listChats(c);
	checks.bothThereAfterRestart =
		afterRestart.some((chat) => chat.id === firstId) &&
		afterRestart.some((chat) => chat.id === secondId) &&
		withTitle(afterRestart, "Diverged fixture").length === 2;
	checks.firstUnchangedAfterRestart =
		(await content(c, firstId)).hash === firstBefore.hash;
	checks.secondUnchangedAfterRestart = Boolean(
		secondId &&
			secondBeforeQuit &&
			(await content(c, secondId)).hash === secondBeforeQuit.hash,
	);
	const state = JSON.parse(
		readFileSync(join(profile, "session-sync.json"), "utf8"),
	) as { tombstones?: string[] };
	checks.nothingTombstoned = (state.tombstones ?? []).length === 0;
	await shot(c, "06-after-restart");

	notes.checks = checks;
	notes.pass = Object.values(checks).every(Boolean);
	writeFileSync(
		join(out, "diverged-proof.json"),
		JSON.stringify(notes, null, 2),
	);
	console.log(JSON.stringify(notes, null, 2));
	c.close();
} finally {
	await app.quit();
	fixture.cleanup();
}
process.exit(notes.pass ? 0 : 1);
