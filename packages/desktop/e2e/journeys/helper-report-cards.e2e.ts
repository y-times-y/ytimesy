import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's report: in a chat on This computer each helper's report showed
// in the main chat as if the person had sent it ("Agent 1 (researcher)
// finished: ..." in a user bubble). A report is the helper's folded finish
// card, as the web shows a cloud helper's, on the app and on the web view of
// the same chat.

const BRIEF = "REPORT-CARD-BRIEF";
const HELPER_REPLY = "Helper report: the readme is current";

/** The open chat as the page shows it: report bubbles and finish cards. */
const READ = `(() => ({
	bubbles: [...document.querySelectorAll('[data-role=user]')]
		.map((e) => e.innerText.trim())
		.filter((text) => /\\((researcher|writer|reviewer|checker)\\) (finished|failed):/.test(text) || text.includes(${JSON.stringify(HELPER_REPLY)})),
	cards: document.querySelectorAll('[data-kind=helper-finish]').length,
}))()`;

type Seen = { bubbles: string[]; cards: number };

test("a helper's report in a chat on this computer is its finish card, never a message from the person, on the app and on the web", () =>
	journey(
		context,
		"helper-report-cards",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Check the readme with a helper";
			app.model.script = (request) => {
				if (request.lastUser.includes(BRIEF) && !request.lastUser.includes(ask))
					return { text: HELPER_REPLY };
				if (request.lastUser.includes(ask) && request.toolsSince === 0)
					return {
						tool: {
							name: "agent",
							input: {
								role: "researcher",
								title: "Read the readme",
								brief: `${BRIEF}: read the readme. Report in one line.`,
							},
						},
					};
				return undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask, 90_000);

			// The helper reports and its report wakes the lead.
			const end = Date.now() + 90_000;
			while (
				Date.now() < end &&
				!app.model.requests.some(
					(request) =>
						request.lastUser.includes(HELPER_REPLY) &&
						!request.lastUser.includes(BRIEF),
				)
			)
				await delay(500);
			await delay(1500);
			await app.waitForState(chatId, "idle", 60_000);

			const wrong: string[] = [];
			const woke = app.model.requests.some(
				(request) =>
					request.lastUser.includes(HELPER_REPLY) &&
					!request.lastUser.includes(BRIEF),
			);
			if (!woke) wrong.push("the helper's report never reached the lead");

			let inApp: Seen = { bubbles: [], cards: 0 };
			const appEnd = Date.now() + 20_000;
			while (Date.now() < appEnd) {
				inApp = await app.c.eval<Seen>(READ, false);
				if (inApp.cards && !inApp.bubbles.length) break;
				await delay(500);
			}
			if (inApp.bubbles.length)
				wrong.push(
					`app: the report shows as the person's message: ${inApp.bubbles.join(" | ").slice(0, 300)}`,
				);
			if (!inApp.cards) wrong.push("app: no helper finish card");
			await app.shot("helper-report-cards-app");

			const web = await WebPage.open(context);
			try {
				await web.openThread(chatId);
				await web.shows(`Echo: ${ask}`);
				let inWeb: Seen = { bubbles: [], cards: 0 };
				const webEnd = Date.now() + 20_000;
				while (Date.now() < webEnd) {
					inWeb = (await web.page.evaluate(READ)) as Seen;
					if (inWeb.cards && !inWeb.bubbles.length) break;
					await delay(500);
				}
				if (inWeb.bubbles.length)
					wrong.push(
						`web: the report shows as the person's message: ${inWeb.bubbles.join(" | ").slice(0, 300)}`,
					);
				if (!inWeb.cards) wrong.push("web: no helper finish card");
				await web.shot("helper-report-cards-web", process.env.E2E_SHOTS);
			} catch (error) {
				await web.keepEvidence("helper-report-cards");
				throw error;
			} finally {
				await web.close();
			}
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["readme-app"] },
	));
