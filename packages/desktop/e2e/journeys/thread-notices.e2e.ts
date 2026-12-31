import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// A question was announced as "Finished" (the page's list learned of it only
// later), and nothing was said about any thread while the app was in front,
// even with another thread on screen.

type Notice = { title: string; body?: string; shown: boolean };

/**
 * Records the page's notices. E2E_REAL_NOTICES=1 also gives each to the system
 * and notes when the system says it showed.
 */
const RECORD = `(() => {
	const Real = window.Notification;
	const real = ${process.env.E2E_REAL_NOTICES === "1"};
	window.notices = [];
	window.inFront = true;
	document.hasFocus = () => window.inFront;
	window.Notification = class {
		static permission = "granted";
		constructor(title, options) {
			this.notice = { title, body: options?.body, shown: false, self: this };
			window.notices.push(this.notice);
			if (!real) return;
			this.real = new Real(title, options);
			this.real.onshow = () => { this.notice.shown = true; };
			this.real.onclick = () => this.onclick?.();
		}
		close() { this.real?.close(); }
	};
})()`;

const notices = (app: Desktop) =>
	app.c.eval<Notice[]>(
		"window.notices.map(({ title, body, shown }) => ({ title, body, shown }))",
		false,
	);

const said = async (app: Desktop) =>
	(await notices(app)).map((notice) => `${notice.title}: ${notice.body}`);

async function told(app: Desktop, line: string) {
	await waitUntil(async () => (await said(app)).includes(line), line);
}

test("a thread that finishes or asks something says so unless it is on screen, once, and a click opens it", () =>
	journey(
		context,
		"thread-notices",
		async (app) => {
			await app.addProjectFromFolder();
			await app.c.eval(RECORD, false);
			let ask = () => {};
			const asked = new Promise<void>((done) => {
				ask = done;
			});
			app.model.script = (request) =>
				request.lastUser.includes("Pick the database") &&
				request.toolsSince === 0
					? {
							until: asked,
							tool: {
								name: "ask_user",
								input: {
									questions: [
										{
											question: "Which database should the shop use?",
											options: [{ label: "Postgres" }, { label: "SQLite" }],
										},
									],
								},
							},
						}
					: undefined;

			// The app is in front on another thread: the question still arrives, as a question.
			const database = await app.startChat("Pick the database");
			const footer = await app.startChat("Fix the footer");
			await app.waitForReply(footer.chatId, "Fix the footer");
			await delay(1500);
			expect(await said(app), "the thread on screen").toEqual([]);
			ask();
			await told(app, "Pick the database: Has a question for you");
			await delay(3000);
			expect(await said(app)).toEqual([
				"Pick the database: Has a question for you",
			]);

			// The click opens that thread.
			await app.c.eval("window.notices[0].self.onclick()", false);
			await waitUntil(
				async () => (await app.path()).includes(database.chatId),
				"the thread of the clicked notice",
			);

			// Behind another app, the open thread notifies too.
			await app.c.eval("window.inFront = false", false);
			await app.send("Postgres please");
			await app.waitForReply(database.chatId, "Postgres please");
			await told(app, "Pick the database: Finished");

			// The switch in Settings holds.
			await app.c.eval(
				`localStorage.setItem("ytimesy-notices", JSON.stringify({ needsYou: true, finished: false }))`,
				false,
			);
			const before = (await said(app)).length;
			await app.send("And the port");
			await app.waitForReply(database.chatId, "And the port");
			await delay(3000);
			expect(await said(app)).toHaveLength(before);
			if (process.env.E2E_REAL_NOTICES === "1")
				expect((await notices(app)).every((notice) => notice.shown)).toBe(true);
		},
		{ repos: ["shop-app"] },
	));
