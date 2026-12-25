import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";
import { eventually } from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23: the server refuses a new chat over its limit. A browser
// said so, with "Try again". The app, where a new chat starts on "This
// computer", said nothing: the page just stayed on an empty new chat.

type Page = <T>(code: string) => Promise<T>;
const CARD = `(document.querySelector('.harness-login')?.innerText ?? '')`;
const NEW_CHAT = `document.querySelector('.sidebar-section-add')?.click()`;

async function inDatabase(work: (db: pg.Client) => Promise<unknown>) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	try {
		await work(db);
	} finally {
		await db.end();
	}
}

/** The person's new chats this hour. No empty chat is left either: one is opened again, which is no new chat. */
async function newChatsThisHour(count: number) {
	await inDatabase(async (db) => {
		await db.query(
			"update agent_session set title='Not empty' where title='New session'",
		);
		await db.query(
			`insert into chat_creation_rate(user_id,minute_start,minute_count,hour_start,hour_count)
			 select distinct user_id,date_trunc('minute',now()),0,date_trunc('hour',now()),$1::int from agent_session
			 on conflict (user_id) do update set hour_start=excluded.hour_start,hour_count=excluded.hour_count,minute_count=0`,
			[count],
		);
	});
}

async function saysSoAndTriesAgain(page: Page) {
	try {
		await newChatsThisHour(40);
		await page(NEW_CHAT);
		await eventually(
			async () => (await page<string>(CARD)) !== "",
			"why no chat was made",
			15_000,
		);
		const said = await page<string>(CARD);
		expect(said).toContain("Couldn't start the chat");
		expect(said).toMatch(/Too many new chats\. Try again in \d+ seconds?\./);
		await newChatsThisHour(0);
		await page(
			`[...document.querySelectorAll('.harness-login button')].find((e) => e.textContent.trim() === 'Try again').click()`,
		);
		await eventually(
			async () => (await page<string>(CARD)) === "",
			"the line to go once a chat can be made",
			15_000,
		);
	} finally {
		await newChatsThisHour(0);
	}
}

const REFUSED = /Too many new chats\. Try again in \d+ seconds?\./;
const FIRST = "Set up the linter";
const LATER = " and fix what it finds";

/** An app of an account whose chats the server holds: only those take a new chat's place there. */
async function heldJourney(
	name: string,
	body: (app: Desktop) => Promise<void>,
) {
	const profile = join(context.root, `profile-${name}`);
	await pairBaseProfile(context, profile, context.cookie2);
	// Seen on GitHub's Macs (runs 51689683673 and 51697075327): the account still
	// had the quit computers of the journeys before, all of one name. The browser
	// journey picked one, so the page rightly said it is offline, not the limit.
	await inDatabase((db) =>
		db.query(
			`update local_device old set revoked_at=now()
			 from (select id,user_id from local_device order by created_at desc limit 1) mine
			 where old.user_id=mine.user_id and old.id<>mine.id and old.revoked_at is null`,
		),
	);
	await newChatsThisHour(40);
	await journey({ ...context, baseProfile: profile }, name, body, {
		repos: ["notes-app"],
		claudeCode: true,
		env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
		expectedToasts: name === "new-chat-own-allowance" ? [] : [REFUSED],
	});
}

// Seen on Linux (second-send-typing, runs 51272509946 and 51662054166): one
// account's journeys share the real limit of six new chats a minute. The
// seventh was refused, and its first message came back into the box.
/** An Enter in a new chat over the limit: said on the page, nothing lost, and the next one goes. */
async function refusedEnterSaysWhy(chat: {
	enterFirst: () => Promise<void>;
	enter: () => Promise<void>;
	type: (text: string) => Promise<void>;
	box: () => Promise<string>;
	toasts: () => Promise<readonly { text: string }[]>;
	sent: () => Promise<string[]>;
}) {
	try {
		await newChatsThisHour(40);
		await chat.enterFirst();
		await eventually(
			async () => (await chat.toasts()).some(({ text }) => REFUSED.test(text)),
			"the page to say why the message did not go",
			15_000,
		);
		expect(await chat.box(), "the message is back").toBe(FIRST);
		await chat.type(LATER);
		expect(await chat.box(), "what is typed next stays after it").toBe(
			FIRST + LATER,
		);
		await newChatsThisHour(0);
		await chat.enter();
		await eventually(
			async () => (await chat.sent()).length > 0,
			"the next Enter to send",
			20_000,
		);
		expect(await chat.sent(), "sent once, whole").toEqual([FIRST + LATER]);
		expect(await chat.box(), "the box").toBe("");
	} finally {
		await newChatsThisHour(0);
	}
}

for (let n = 1; n <= 90; n++)
test(`${n} in the app, an Enter the limit refuses says why and keeps every letter`, () =>
	heldJourney(`new-chat-limit-enter-${n}`, async (app) => {
		await app.c.eval(`(() => { const l = (window.__probe = []); const t0 = performance.now(); const say = (...a) => l.push(Math.round(performance.now() - t0) + ' ' + a.join(' ')); window.__say = say; let sc = null; let tl = ''; const dom = () => { const c = document.querySelector('[data-sonner-toaster]'); const now = JSON.stringify([document.querySelectorAll('section[aria-label^=Notifications]').length, c ? c.outerHTML.length : -1, [...document.querySelectorAll('[data-sonner-toast]')].map((e) => [e.dataset.type, e.dataset.mounted, e.dataset.removed, e.textContent])]); if (now !== tl) { tl = now; say('toaster', now); } }; new MutationObserver(dom).observe(document, { childList: true, subtree: true, characterData: true }); setInterval(dom, 20); addEventListener('error', (e) => say('error', e.message)); addEventListener('unhandledrejection', (e) => say('rejection', String(e.reason))); const f = window.fetch; window.fetch = async (...a) => { const u = String(a[0]?.url ?? a[0]).split('?')[0].slice(-90); say('fetch', u); try { const r = await f(...a); let b = ''; if (u.includes('_serverFn')) b = (await r.clone().text().catch(() => '')).slice(0, 160); say('answer', u, r.status, b); return r; } catch (e) { say('fetch failed', u, String(e)); throw e; } }; let last = ''; setInterval(() => { const now = JSON.stringify([document.querySelector('textarea')?.value, document.querySelector('.harness-login')?.innerText?.slice(0, 80), document.querySelectorAll('[data-role=user]').length, location.pathname]); if (now !== last) { last = now; say('page', now); } }, 20); addEventListener('keydown', e => e.key === 'Enter' && say('ENTER'), true); })()`, false);

		app.model.sent.add(FIRST + LATER);
		try { await refusedEnterSaysWhy({
			enterFirst: async () => {
				await app.startChatInAddedFolder(FIRST, {
					source: "claude-code",
					raw: true,
				});
			},
			enter: async () => {
				for (const type of ["rawKeyDown", "keyUp"])
					await app.c.send("Input.dispatchKeyEvent", {
						type,
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
					});
			},
			type: async (text) => {
				await app.c.send("Input.insertText", { text });
			},
			box: () =>
				app.c.eval<string>(`document.querySelector('textarea').value`, false),
			toasts: () => app.toasts(),
			sent: async () =>
				(await app.path()).startsWith("/thread/")
					? (await app.history())
							.filter((message) => message.role === "user")
							.map((message) => message.text.trim())
					: [],
		});
		} catch (error) {
			console.log('[probe] FAILED', n, JSON.stringify(await app.toasts()));
			console.log('[probe] recorders', await app.c.eval<string>("JSON.stringify([window.__e2eToasts, window.__e2eErrorToasts, document.visibilityState, document.hasFocus()])", false));
			console.log(await app.c.eval<string>("window.__probe.filter((l) => !l.includes('865c40990')).join('\\n')", false));
			throw error;
		}
	}));

