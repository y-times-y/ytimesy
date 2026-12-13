import pg from "pg";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The after-deploy check of 2026-12-12 on the live site: in a browser a chat
// showed only its latest turn; earlier replies were not on the page and could
// not be loaded. A chat opens on its last few turns (transcript-page.ts) and
// older ones load on scrolling up, so a person must always reach every turn.

/** The seeded cloud chat with seven turns (global-setup: --long 14). */
const LONG = "Long thread";
const longTurns = Array.from(
	{ length: 7 },
	(_, i) =>
		`L ${i + 1}: the config is read on every request. Can you fix that?`,
);

test("in a browser, a cloud chat with seven turns shows every turn (scrolling up), and a reload keeps them", () =>
	journey(context, "older-turns-cloud-web", async () => {
		let web: WebPage | null = null;
		try {
			web = await WebPage.open(context);
			const errorsAtLoad = web.pageErrors.length;
			await web.openThreadByTitle(LONG);
			expect(await web.shows(longTurns[6] as string)).toBe(true);
			expect(await web.userMessages(), "every turn, on open").toEqual(
				expect.arrayContaining(longTurns),
			);
			await web.reload();
			await web.shows(longTurns[6] as string);
			expect(await web.userMessages(), "every turn, after a reload").toEqual(
				expect.arrayContaining(longTurns),
			);
			expect
				.soft(web.pageErrors.slice(errorsAtLoad), "no page error")
				.toEqual([]);
		} catch (error) {
			await web?.keepEvidence("older-turns-cloud-web");
			throw error;
		} finally {
			await web?.close();
		}
	}));

/**
 * A cloud turn as the turn runner writes it (no cloud box runs here): its
 * rows from its user message on through agent_session_write_turn_rows, the
 * chat's items revision bumped as ROWS_BUMP does (api-turns.ts), and the
 * chat's turn status.
 */
async function writeTurnRows(
	chatId: string,
	items: unknown[],
	status: "running" | "completed" | "idle",
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		await client.query(
			`with locked as (select s.id, s.items_rev+1 as rev, coalesce(s.items_len, jsonb_array_length(s.items)) as len
			   from agent_session s where s.id=$1 for update),
			 written as (select agent_session_write_turn_rows(locked.id, $2, $3::jsonb, locked.rev) as base from locked)
			 update agent_session s set items_rev=locked.rev, items_len=locked.len,
			   items_base=case when written.base<coalesce(s.items_base, locked.len) then written.base else s.items_base end,
			   turn_status=$4, updated_at=now()
			 from locked, written where s.id=locked.id`,
			[chatId, (items[0] as { id: string }).id, JSON.stringify(items), status],
		);
	} finally {
		await client.end();
	}
}

test("in a browser, a cloud chat with seven turns keeps every turn while a new turn runs and ends, and after a reload", () =>
	journey(context, "older-turns-cloud-web-turn", async () => {
		let web: WebPage | null = null;
		try {
			web = await WebPage.open(context);
			const chatId = await web.openThreadByTitle(LONG);
			expect(await web.shows(longTurns[6] as string)).toBe(true);
			const ask = {
				kind: "userMessage",
				id: "00000000-0000-4000-8000-0000000000e8",
				text: "L 8: and the cache?",
			};
			await writeTurnRows(chatId, [ask], "running");
			expect(await web.shows("L 8: and the cache?")).toBe(true);
			const reply = {
				kind: "agentMessage",
				id: "agent-L-8",
				text: "Here is the cache fix for L 8.",
				phase: "final_answer",
			};
			await writeTurnRows(chatId, [ask, reply], "running");
			await writeTurnRows(chatId, [ask, reply], "idle");
			expect(await web.shows("Here is the cache fix for L 8.")).toBe(true);
			const all = [...longTurns, "L 8: and the cache?"];
			expect(
				await web.userMessages(),
				"every turn, after a turn ran in the open chat",
			).toEqual(expect.arrayContaining(all));
			await web.reload();
			await web.shows("Here is the cache fix for L 8.");
			expect(await web.userMessages(), "every turn, after a reload").toEqual(
				expect.arrayContaining(all),
			);
		} catch (error) {
			await web?.keepEvidence("older-turns-cloud-web-turn");
			throw error;
		} finally {
			await web?.close();
		}
	}));

test("in the app, a cloud chat with seven turns shows every turn (scrolling up), and a reload keeps them", () =>
	journey(context, "older-turns-cloud-app", async (app) => {
		const chatId = await app.threadByTitle(LONG);
		await app.openThread(chatId);
		expect(await app.userMessages(), "every turn, on open").toEqual(
			expect.arrayContaining(longTurns),
		);
		await app.reload();
		await app.openThread(chatId);
		expect(await app.userMessages(), "every turn, after a reload").toEqual(
			expect.arrayContaining(longTurns),
		);
	}));

test("from the web, a chat on the computer with six turns shows every turn, a send from the browser keeps them, and a reload keeps them", () =>
	journey(
		context,
		"older-turns-mac-web",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const asks = Array.from(
					{ length: 6 },
					(_, i) => `Step ${i + 1} of the release`,
				);
				const chat = await app.startChat(asks[0] as string, {
					folder: "shop-app",
				});
				await app.waitForReply(chat.chatId, asks[0] as string);
				for (const ask of asks.slice(1)) {
					await app.send(ask);
					await app.waitForReply(chat.chatId, ask);
				}
				expect(await app.userMessages(), "the app shows every turn").toEqual(
					expect.arrayContaining(asks),
				);

				web = await WebPage.open(context);
				const errorsAtLoad = web.pageErrors.length;
				await web.openComputerChat(chat.chatId, asks[0] as string);
				expect(await web.shows(`Echo: ${asks[5]}`)).toBe(true);
				expect(await web.userMessages(), "every turn, on open").toEqual(
					expect.arrayContaining(asks),
				);

				app.model.sent.add("Step 7 of the release");
				await web.send("Step 7 of the release");
				expect(await web.shows("Echo: Step 7 of the release")).toBe(true);
				expect(
					await web.userMessages(),
					"every turn, after a send from the browser",
				).toEqual(expect.arrayContaining([...asks, "Step 7 of the release"]));

				await web.reload();
				await web.openComputerChat(chat.chatId, asks[0] as string);
				await web.shows("Echo: Step 7 of the release");
				expect(await web.userMessages(), "every turn, after a reload").toEqual(
					expect.arrayContaining([...asks, "Step 7 of the release"]),
				);
				expect
					.soft(web.pageErrors.slice(errorsAtLoad), "no page error")
					.toEqual([]);
			} catch (error) {
				await web?.keepEvidence("older-turns-mac-web");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["shop-app"] },
	));
