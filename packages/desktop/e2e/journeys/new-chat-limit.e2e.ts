import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { eventually } from "../move";
import { WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-23: the server refuses a new chat over its limit. A browser
// said so, with "Try again". The app, where a new chat starts on "This
// computer", said nothing: the page just stayed on an empty new chat.

type Page = <T>(code: string) => Promise<T>;
const CARD = `(document.querySelector('.harness-login')?.innerText ?? '')`;
const NEW_CHAT = `document.querySelector('.sidebar-section-add')?.click()`;

/** The person's new chats this hour. No empty chat is left either: one is opened again, which is no new chat. */
async function newChatsThisHour(count: number) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	try {
		await db.query(
			"update agent_session set title='Not empty' where title='New session'",
		);
		await db.query(
			`insert into chat_creation_rate(user_id,minute_start,minute_count,hour_start,hour_count)
			 select distinct user_id,date_trunc('minute',now()),0,date_trunc('hour',now()),$1::int from agent_session
			 on conflict (user_id) do update set hour_start=excluded.hour_start,hour_count=excluded.hour_count,minute_count=0`,
			[count],
		);
	} finally {
		await db.end();
	}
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

test("in the app, a new chat the server refuses says why, and Try again works", () =>
	journey(context, "new-chat-limit", async (app) => {
		await app.openSidebar();
		await saysSoAndTriesAgain((code) => app.c.eval(code, false));
	}));

test("in a browser, a new chat the server refuses says why, and Try again works", () =>
	journey(context, "web-new-chat-limit", async () => {
		const web = await WebPage.open(context);
		try {
			await web.openThreadByTitle("Thread 1");
			await delay(1000);
			await saysSoAndTriesAgain(
				<T>(code: string) => web.page.evaluate(code) as Promise<T>,
			);
		} catch (error) {
			await web.keepEvidence("new-chat-limit");
			throw error;
		} finally {
			await web.close();
		}
	}));
