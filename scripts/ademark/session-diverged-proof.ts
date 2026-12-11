// The real desktop app on a session that went two ways: imported here, continued here, and continued in its
// own tool. SYNTHETIC sessions only (hidden window, throwaway profile and database, a fixture HOME; never your
// real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-diverged-proof.ts --out <dir> [--port 49030] [--tools claude,codex,opencode]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Steps:
//   1  the first import is clicked: the fixture sessions become chats (two JSONL formats and one SQLite store)
//   2  per tool: the chat is continued here (one message, answered by the scripted model); its original grows;
//      "Continue a session" shows the quiet line on that row only; "Import as new chat" makes a second chat with
//      the newer history; the first chat is byte-for-byte what it was
//   3  an ordinary row still opens its existing chat
//   4  the original grows again: the sync refreshes the untouched second chat in place (no third chat)
//   5  the second chat is archived from the sidebar and brought back with Undo, then archived and left so: the
//      row never asks again for turns already brought in, nothing is tombstoned, the first chat is as it was
//   6  the second chat is continued here too and the original grows: the row says newer, and the action makes a
//      third chat
//   7  the continued second chat is archived and the third is put away: nothing comes back by itself; once the
//      original grows past what was put away the row says so
//   8  the app quits and starts again: every chat is in the store, unchanged; no tombstones
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { importedChatId } from "../../packages/desktop/src/local/agent-session-import";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";
import {
	answerText,
	claudeSession,
	codexSession,
	type GrowableSession,
	opencodeSession,
	userText,
} from "./session-diverged-fixtures";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49030" },
		tools: { type: "string", default: "claude,codex,opencode" },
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

// ---- the fixture: one growable session per tool and one plain one, in one folder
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
const wanted = new Set(String(values.tools).split(","));
const grown: GrowableSession[] = [
	claudeSession(
		fixture.home,
		cwd,
		"div-claude",
		"Diverged fixture about the parser",
		3,
		40,
	),
	codexSession(
		fixture.home,
		cwd,
		"div-codex",
		"Diverged fixture about the cache",
		3,
		80,
	),
	opencodeSession(
		fixture.home,
		cwd,
		"ses_div",
		"Diverged fixture about the router",
		3,
		120,
	),
].filter((session) => wanted.has(session.agent));
const plain = claudeSession(
	fixture.home,
	cwd,
	"div-plain",
	"Plain fixture about the queue",
	3,
	200,
);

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
/** The listed session with this title: its opaque key. */
async function keyOf(c: Cdp, title: string) {
	const sessions = await c.eval<{ id: string; title: string | null }[]>(
		`${API}.list({ refresh: true }).then(r => r.sessions)`,
	);
	const found = sessions.find((session) => session.title === title);
	if (!found) throw new Error(`session not listed: ${title}`);
	return found.id;
}
/** The chat's row in the sidebar, with what is collapsed opened until it shows. */
async function sidebarRow(c: Cdp, chatId: string) {
	const row = `document.querySelector('[data-chat-id="${chatId}"]')`;
	for (let attempt = 0; attempt < 12; attempt++) {
		if (
			await c.eval<boolean>(
				`Boolean(${row}?.querySelector('button.sidebar-chat'))`,
				false,
			)
		)
			return row;
		await c.eval(
			`(() => { for (const b of document.querySelectorAll('[aria-expanded="false"], button')) { const t = (b.textContent || '').trim(); if (b.getAttribute('aria-expanded') === 'false' || /^(show|more|older|view)/i.test(t)) b.click(); } })()`,
			false,
		);
		await delay(600);
	}
	return null;
}
async function home(c: Cdp) {
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);
}
/** One message sent in this chat here; true once the scripted model's answer shows. */
async function continueHere(c: Cdp, chatId: string, text: string) {
	await home(c);
	const row = await sidebarRow(c, chatId);
	if (!row) return false;
	await c.eval(`${row}.querySelector('button.sidebar-chat').click()`, false);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="Follow up"]')`,
		60_000,
	);
	await delay(1500);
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
	const answered = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(text)}) && document.body.innerText.includes("Hello there")`,
		60_000,
	);
	await delay(5000);
	return answered;
}
/** "Import as new chat" on this session's row: the id of the chat it made, or null. */
async function importAsNew(c: Cdp, key: string) {
	const idsBefore = new Set((await listChats(c)).map((chat) => chat.id));
	const clicked = await c.eval<boolean>(
		`(() => { const row = ${SESSIONS}.querySelector('.agent-sessions-row[data-session-id="${key}"]'); const action = row?.parentElement.querySelector('.agent-sessions-newer-action'); if (!action) return false; action.click(); return true; })()`,
		false,
	);
	if (!clicked) return null;
	let made: string | null = null;
	for (let i = 0; i < 150 && !made; i++) {
		await delay(200);
		made =
			(await listChats(c)).find((chat) => !idsBefore.has(chat.id))?.id ?? null;
	}
	await waitFor(c, `!${SESSIONS}`, 20_000);
	await delay(3000);
	return made;
}
/** The ordinary Archive on the chat's row in the sidebar; the toast's text after it. */
async function archiveFromSidebar(c: Cdp, chatId: string) {
	await home(c);
	const row = await sidebarRow(c, chatId);
	if (!row) return { found: false, toast: "" };
	const box = await c.eval<{ x: number; y: number }>(
		`(() => { const r = ${row}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...box });
	await delay(300);
	const found = await c.eval<boolean>(
		`(() => { const b = ${row}.querySelector('.sidebar-chat-archive[aria-label^="Archive"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	await delay(1500);
	const toast = await c.eval<string>(
		`[...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.textContent).join(' | ')`,
		false,
	);
	return { found, toast };
}
const tombstones = () =>
	(
		JSON.parse(readFileSync(join(profile, "session-sync.json"), "utf8")) as {
			tombstones?: string[];
		}
	).tombstones ?? [];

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
	notes.importedChats = (await listChats(c)).filter(
		(chat) => chat.imported,
	).length;
	await openSessions(c);
	checks.noLineBeforeContinuing = (await rowsOf(c)).every(
		(row) => row.line === null,
	);
	await shot(c, "01-list-before");

	// ---- 2. per tool: continue here, the original grows, the row says so, a second chat is made
	type Flow = {
		session: GrowableSession;
		key: string;
		firstId: string;
		secondId: string | null;
		first: Awaited<ReturnType<typeof content>>;
		mine: string;
	};
	const flows: Flow[] = [];
	for (const session of grown) {
		const tool = session.agent;
		const ok: Record<string, boolean> = {};
		const key = await keyOf(c, session.title);
		const firstId = importedChatId(key);
		ok.imported = (await listChats(c)).some(
			(chat) => chat.id === firstId && chat.imported,
		);
		const mine = `Please carry on from here, ${tool}`;
		ok.continuedHereAnswered = await continueHere(c, firstId, mine);
		const first = await content(c, firstId);
		ok.firstHoldsMyMessage = first.text.includes(mine);
		await openSessions(c);
		ok.noLineUntilOriginalGrows =
			(await rowsOf(c)).find((row) => row.id === key)?.line === null;
		session.grow(3, 2);
		await delay(1200);
		await openSessions(c);
		const rows = await rowsOf(c);
		const row = rows.find((one) => one.id === key);
		notes[`${tool}.rowLine`] = row?.line ?? null;
		ok.lineOnDivergedRow =
			row?.line === `Newer in ${session.name}` &&
			row?.action === "Import as new chat" &&
			row.slotHeight === 58;
		ok.lineOnNoOtherRow = rows
			.filter((one) => one.id !== key)
			.every((one) => one.line === null && one.slotHeight === 34);
		await shot(c, `02-${tool}-row-says-newer`);
		const secondId = await importAsNew(c, key);
		ok.secondChatMade = Boolean(secondId) && secondId !== firstId;
		ok.secondChatOpened = Boolean(
			secondId &&
				String(await c.eval<string>(`location.pathname`, false)).includes(
					secondId,
				),
		);
		const second = secondId ? await content(c, secondId) : null;
		notes[`${tool}.items`] = { first: first.items, second: second?.items };
		ok.secondHasNewerHistory = Boolean(
			second?.text.includes(userText(session.title, 4)) &&
				second.text.includes(answerText(session.title, 4)),
		);
		ok.secondHasNoneOfMyMessage = Boolean(
			second && !second.text.includes(mine),
		);
		ok.firstUnchanged = (await content(c, firstId)).hash === first.hash;
		ok.sameTitleTwoChats =
			withTitle(await listChats(c), session.title).length === 2;
		await openSessions(c);
		ok.rowQuietAfterImport =
			(await rowsOf(c)).find((one) => one.id === key)?.line === null;
		for (const [name, value] of Object.entries(ok))
			checks[`${tool}.${name}`] = value;
		flows.push({ session, key, firstId, secondId, first, mine });
	}

	// ---- 3. an ordinary row opens its existing chat
	const plainId = importedChatId(await keyOf(c, plain.title));
	await openSessions(c);
	const countBeforePlain = (await listChats(c)).length;
	await c.eval(
		`[...${SESSIONS}.querySelectorAll('.agent-sessions-row')].find((row) => row.querySelector('.agent-sessions-title').textContent === ${JSON.stringify(plain.title)}).click()`,
		false,
	);
	await waitFor(c, `!${SESSIONS}`, 20_000);
	await delay(2500);
	checks.plainRowOpensItsExistingChat =
		String(await c.eval<string>(`location.pathname`, false)).includes(
			plainId,
		) && (await listChats(c)).length === countBeforePlain;

	// The rest follows one session: the first tool's.
	const flow = flows[0];
	if (!flow?.secondId) throw new Error("no second chat to go on with");
	const { session, key, firstId, first } = flow;
	const secondId = flow.secondId;
	const quiet = async () => {
		await openSessions(c);
		return (await rowsOf(c)).find((row) => row.id === key)?.line === null;
	};
	const firstSame = async () => (await content(c, firstId)).hash === first.hash;

	// ---- 4. the original grows again: the untouched second chat follows it in place
	session.grow(5, 1);
	await delay(21_000);
	notes.syncNudge = await c.eval(`${API}.syncNudge('focus', true)`);
	let refreshed = false;
	for (let i = 0; i < 60 && !refreshed; i++) {
		await delay(500);
		refreshed = (await content(c, secondId)).text.includes(
			userText(session.title, 5),
		);
	}
	checks.untouchedSecondChatFollowsOriginal = refreshed;
	checks.noThirdChatFromSync =
		withTitle(await listChats(c), session.title).length === 2;
	checks.firstUnchangedAfterSync = await firstSame();
	checks.rowQuietWhileSecondIsUntouched = await quiet();

	// ---- 5. archive the second chat from the sidebar, then Undo
	const secondBeforeArchive = await content(c, secondId);
	const archived = await archiveFromSidebar(c, secondId);
	notes.archiveUntouched = archived;
	checks.archiveButtonFound = archived.found;
	checks.archiveToastSaysArchived = archived.toast.includes("Archived");
	checks.archivedChatLeavesTheList = !(await listChats(c)).some(
		(chat) => chat.id === secondId,
	);
	checks.archivedChatStaysInTheStore =
		(await content(c, secondId)).hash === secondBeforeArchive.hash;
	// Undo, on the toast that is still showing.
	const undone = await c.eval<boolean>(
		`(() => { const b = document.querySelector('[data-sonner-toast] button[data-button], [data-sonner-toast] [data-action]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	await delay(1500);
	checks.undoBringsItBack =
		undone && (await listChats(c)).some((chat) => chat.id === secondId);
	checks.secondUnchangedByArchiveAndUndo =
		(await content(c, secondId)).hash === secondBeforeArchive.hash;
	// Archived again and left so: the row must not ask again for turns already brought in.
	const again = await archiveFromSidebar(c, secondId);
	checks.archivedAgain =
		again.found && !(await listChats(c)).some((chat) => chat.id === secondId);
	checks.rowDoesNotNagWhileSecondIsArchived = await quiet();
	await shot(c, "05-row-quiet-with-second-archived");
	// A sync pass with the second chat archived: nothing is read into it, nothing comes back.
	await delay(21_000);
	await c.eval(`${API}.syncNudge('focus', true)`);
	await delay(3000);
	checks.archivedSecondNotBroughtBackBySync =
		!(await listChats(c)).some((chat) => chat.id === secondId) &&
		withTitle(await listChats(c), session.title).length === 1;
	checks.nothingTombstonedByArchive = tombstones().length === 0;
	checks.firstUnchangedByArchive = await firstSame();
	// Brought back for the next step (the same store call the Undo makes).
	await c.eval(
		`window.ytimesyDesktop.chats.hide({ chatId: ${JSON.stringify(secondId)}, hidden: false })`,
	);
	await delay(800);
	checks.secondListedAgain = (await listChats(c)).some(
		(chat) => chat.id === secondId,
	);

	// ---- 6. the second chat is continued here too; the original grows; a third chat
	const mineTwo = "And carry on in the second chat";
	checks.secondContinuedHere = await continueHere(c, secondId, mineTwo);
	const second = await content(c, secondId);
	checks.secondHoldsMySecondMessage = second.text.includes(mineTwo);
	checks.rowQuietUntilOriginalGrowsAgain = await quiet();
	session.grow(6, 1);
	await delay(1200);
	await openSessions(c);
	const thirdRow = (await rowsOf(c)).find((row) => row.id === key);
	checks.rowSaysNewerForAThirdChat =
		thirdRow?.line === `Newer in ${session.name}` &&
		thirdRow.action === "Import as new chat";
	await shot(c, "06-row-says-newer-again");
	const thirdId = await importAsNew(c, key);
	checks.thirdChatMade =
		Boolean(thirdId) && thirdId !== firstId && thirdId !== secondId;
	const third = thirdId ? await content(c, thirdId) : null;
	checks.thirdHasNewestHistory = Boolean(
		third?.text.includes(userText(session.title, 6)),
	);
	checks.thirdHasNoneOfMyMessages = Boolean(
		third && !third.text.includes(flow.mine) && !third.text.includes(mineTwo),
	);
	checks.firstUnchangedByThird = await firstSame();
	checks.secondUnchangedByThird =
		(await content(c, secondId)).hash === second.hash;
	checks.threeChatsOfTheSession =
		withTitle(await listChats(c), session.title).length === 3;
	checks.rowQuietAfterThird = await quiet();

	// ---- 7. the continued second chat is archived; the third is put away; nothing comes back
	const archivedContinued = await archiveFromSidebar(c, secondId);
	notes.archiveContinued = archivedContinued;
	await delay(2000);
	notes.continuedSecondListedAfterArchive = (await listChats(c)).some(
		(chat) => chat.id === secondId,
	);
	checks.continuedSecondKeptInTheStore =
		(await content(c, secondId)).hash === second.hash;
	checks.rowQuietAfterArchivingContinuedSecond = await quiet();
	const thirdPutAway = thirdId ? await archiveFromSidebar(c, thirdId) : null;
	checks.thirdPutAway = Boolean(
		thirdPutAway?.found &&
			!(await listChats(c)).some((chat) => chat.id === thirdId),
	);
	checks.rowQuietWithNewestPutAway = await quiet();
	await delay(21_000);
	await c.eval(`${API}.syncNudge('focus', true)`);
	await delay(3000);
	checks.nothingComesBackByItself =
		!(await listChats(c)).some((chat) => chat.id === thirdId) &&
		tombstones().length === 0;
	// The original grows past what was put away: these turns were never brought in, so the row says so.
	session.grow(7, 1);
	await delay(1200);
	await openSessions(c);
	checks.rowSaysNewerOnceOriginalGrowsPastWhatWasPutAway =
		(await rowsOf(c)).find((row) => row.id === key)?.line ===
		`Newer in ${session.name}`;
	await shot(c, "07-row-after-growing-past-put-away");
	// The sync never reads into the chat that was put away.
	await delay(21_000);
	await c.eval(`${API}.syncNudge('focus', true)`);
	await delay(3000);
	checks.putAwayThirdNeverReadAgain = Boolean(
		thirdId && third && (await content(c, thirdId)).hash === third.hash,
	);
	checks.firstUnchangedAtTheEnd = await firstSame();

	// ---- 8. quit and start again
	const before: Record<string, string> = {};
	for (const one of flows) {
		before[one.firstId] = (await content(c, one.firstId)).hash;
		if (one.secondId)
			before[one.secondId] = (await content(c, one.secondId)).hash;
	}
	if (thirdId) before[thirdId] = (await content(c, thirdId)).hash;
	const listedBefore = (await listChats(c)).map((chat) => chat.id).sort();
	c.close();
	await app.quit();
	({ app, c } = await open("second start"));
	await delay(3000);
	let same = true;
	for (const [id, hash] of Object.entries(before))
		if ((await content(c, id)).hash !== hash) same = false;
	checks.everyChatUnchangedAfterRestart = same;
	notes.chatsCheckedAfterRestart = Object.keys(before).length;
	checks.firstChatsUnchangedSinceTheyWereContinued = (
		await Promise.all(
			flows.map(
				async (one) => (await content(c, one.firstId)).hash === one.first.hash,
			),
		)
	).every(Boolean);
	checks.sameChatsListedAfterRestart =
		JSON.stringify((await listChats(c)).map((chat) => chat.id).sort()) ===
		JSON.stringify(listedBefore);
	checks.nothingTombstoned = tombstones().length === 0;
	await shot(c, "08-after-restart");

	notes.checks = checks;
	notes.passed = Object.values(checks).filter(Boolean).length;
	notes.failed = Object.entries(checks)
		.filter(([, value]) => !value)
		.map(([name]) => name);
	notes.pass = (notes.failed as string[]).length === 0;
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
