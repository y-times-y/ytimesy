import { expect, inject, test } from "vitest";
import { onChatGptPlan } from "../cloud-plan";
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

// The after-deploy check's chat on the live site (2026-12-13): a new cloud
// chat on the test account's ChatGPT plan showed only its last message after
// its third send. A send on the plan route queued its turn with the chat's
// transcript as the send had read it, and the send reads only the chat's row.
test("in a browser, a send in a cloud chat on a ChatGPT plan keeps the chat's earlier turns, on the page and after a reload", () =>
	journey(context, "older-turns-cloud-plan-send", async () => {
		let web: WebPage | null = null;
		let undoPlan: (() => Promise<void>) | null = null;
		try {
			web = await WebPage.open(context);
			const chatId = await web.openThreadByTitle(LONG);
			undoPlan = await onChatGptPlan(context, chatId, "gpt-6.1-terra");
			await web.reload();
			await web.openThreadByTitle(LONG);
			expect(await web.shows(longTurns[6] as string)).toBe(true);
			await web.send("L 8: and the cache?");
			expect(await web.shows("L 8: and the cache?"), "the message sent").toBe(
				true,
			);
			const all = [...longTurns, "L 8: and the cache?"];
			expect(await web.userMessages(), "every turn, after the send").toEqual(
				expect.arrayContaining(all),
			);
			await web.reload();
			await web.openThreadByTitle(LONG);
			await web.shows("L 8: and the cache?");
			expect(await web.userMessages(), "every turn, after a reload").toEqual(
				expect.arrayContaining(all),
			);
		} catch (error) {
			await web?.keepEvidence("older-turns-cloud-plan-send");
			throw error;
		} finally {
			await web?.close();
			await undoPlan?.();
		}
	}));
