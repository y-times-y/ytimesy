import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_DEV_SERVER,
	CLAUDE_SLOW_START,
	type Desktop,
	journey,
} from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's decision: Stop ends the running turn only. What waits behind it
// in this computer's queue stays and goes on, as in a cloud chat: the oldest
// waiting message starts the next turn once the stopped one has ended, then the
// one after it. It used to be dropped with an error toast.

/** The app's window or a browser tab: both run a line of page code. */
type Page = { eval<T>(code: string, wait?: boolean): Promise<T> };
const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
const button = (name: string) =>
	`document.querySelectorAll('button[aria-label="${name} queued message"]').length`;

const LONG = "A long turn that gets stopped";
const FIRST = "First waiting message";
const SECOND = "Second waiting message";
const LATER = "Sent after the Stop";

async function until(what: string, check: () => Promise<boolean>, ms = 20_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(150);
	}
}
const pressStop = async (page: Page) => {
	await until("Stop", () => page.eval<boolean>(`Boolean(${STOP})`, false));
	await page.eval(`${STOP}.click()`, false);
};
const shows = (page: Page, text: string) =>
	page.eval<boolean>(
		`[...document.querySelectorAll('[data-role=user]')].filter((e) => e.innerText.includes(${JSON.stringify(text)})).length === 1`,
		false,
	);
/** How many messages wait, each with its Send, Edit and Remove. */
const waiting = (page: Page) =>
	page.eval<number[]>(
		`[${button("Send")}, ${button("Edit")}, ${button("Remove")}]`,
		false,
	);
/**
 * Requests whose newest message holds `text`: after a stopped turn the request
 * also carries the earlier messages nobody answered.
 */
const asked = (app: Desktop, text: string) =>
	app.model.requests.filter(({ lastUser }) => {
		if (lastUser.includes("ytimesy-child-event:")) return false;
		const at = lastUser.lastIndexOf(text);
		return (
			at >= 0 &&
			[LONG, FIRST, SECOND, LATER].every(
				(other) => other === text || lastUser.lastIndexOf(other) < at,
			)
		);
	}).length;
const clean = async (app: Desktop) => {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts, "error toasts").toEqual([]);
	expect(pageErrors, "page errors").toEqual([]);
};

for (const source of ["anthropic", "claude-code"] as const) {
	const route = source === "anthropic" ? "a key" : "Claude Code";

	test(`Stop keeps the queue (${route}): the waiting messages stay, run once each in order, and one sent after the Stop goes last`, () =>
		journey(
			context,
			`stop-keeps-queue-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				const releaseLong = app.model.hold(LONG);
				const releaseFirst = app.model.hold(FIRST);
				await app.send(LONG);
				await until("the long turn", async () => asked(app, LONG) > 0);
				await app.send(FIRST);
				await app.send(SECOND);
				await until("two waiting", async () =>
					(await waiting(app.c)).every((count) => count === 2),
				);
				await pressStop(app.c);

				// The oldest waiting message starts by itself; the other still waits.
				await until("the first one's own turn", async () =>
					Boolean(asked(app, FIRST)),
				);
				await until("one waiting", async () =>
					(await waiting(app.c)).every((count) => count === 1),
				);
				expect(asked(app, SECOND), "one turn at a time").toBe(0);
				await app.shot(`stop-keeps-queue-${source}`);

				await app.send(LATER);
				await app.reload();
				if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
				await until("both after a reload", async () =>
					(await waiting(app.c)).every((count) => count === 2),
				);
				for (const text of [LONG, FIRST, SECOND, LATER])
					expect(await shows(app.c, text), `${text}: shown once`).toBe(true);

				// A second Stop ends that turn, and the next one goes on.
				await pressStop(app.c);
				await until("the second one's own turn", async () =>
					Boolean(asked(app, SECOND)),
				);
				// A later request also carries the stopped messages: the holds go now.
				releaseLong();
				releaseFirst();
				await until("the last one's own turn", async () =>
					Boolean(asked(app, LATER)),
				);
				// The page follows turns the computer started by itself.
				// (The scripted model echoes the first message nobody answered, so the
				// second one's reply is found by its place, not by its text.)
				await until("a reply under the second one", async () => {
					const shown = await app.history();
					const at = shown.findIndex(
						({ role, text }) => role === "user" && text.includes(SECOND),
					);
					const next = shown[at + 1];
					return (
						at >= 0 && next?.role === "assistant" && next.text.includes("Echo:")
					);
				});
				await app.waitForReply(chatId, LATER, 15_000);
				await delay(5000);
				// Each turn once, in the order they were sent.
				const first = (text: string) =>
					app.model.requests.findIndex(
						({ lastUser }) =>
							lastUser.includes(text) &&
							!lastUser.includes("ytimesy-child-event:"),
					);
				const order = [LONG, FIRST, SECOND, LATER].map(first);
				expect([...order].sort((x, y) => x - y)).toEqual(order);
				for (const text of [FIRST, SECOND, LATER]) {
					expect(asked(app, text), `${text}: asked once`).toBe(1);
					expect(await shows(app.c, text), `${text}: shown once`).toBe(true);
				}
				const page = await app.c.eval<string>("document.body.innerText", false);
				expect(page, "the stopped turn did not go on").not.toContain(
					`Echo: ${FIRST}`,
				);
				expect(await waiting(app.c)).toEqual([0, 0, 0]);
				await clean(app);
			},
			{ repos: ["queue-app"], claudeCode: source === "claude-code" },
		));
}

test("Stop pressed in a browser keeps the queue of a chat on the computer", () =>
	journey(
		context,
		"stop-keeps-queue-web",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const title = "Write the release notes";
				const { chatId } = await app.startChat(title, {
					source: "claude-code",
				});
				await app.waitForReply(chatId, title);
				web = await WebPage.open(context);
				await web.openComputerChat(chatId, title);
				expect(await web.shows(`Echo: ${title}`), "the chat is open").toBe(
					true,
				);
				const tab = web.page;
				const page: Page = { eval: (code) => tab.evaluate(code) as never };
				for (const text of [LONG, FIRST, SECOND]) app.model.sent.add(text);
				app.model.hold(LONG);
				const releaseFirst = app.model.hold(FIRST);
				await web.send(LONG);
				await until("the long turn", async () => asked(app, LONG) > 0);
				await web.send(FIRST);
				await web.send(SECOND);
				await until("two waiting", async () =>
					(await waiting(page)).every((count) => count === 2),
				);
				await pressStop(page);
				await until("the first one's own turn", async () =>
					Boolean(asked(app, FIRST)),
				);
				await until("one waiting", async () =>
					(await waiting(page)).every((count) => count === 1),
				);
				await web.shot("stop-keeps-queue-web");
				releaseFirst();
				expect(await web.shows(`Echo: ${SECOND}`), "the second").toBe(true);
				await app.waitForState(chatId, "idle", 30_000);
				await delay(3000);
				expect([asked(app, FIRST), asked(app, SECOND)]).toEqual([1, 1]);
				await clean(app);
			} finally {
				await web?.close();
			}
		},
		{ repos: ["queue-app"], claudeCode: true },
	));

test("the queue survives a Stop and a restart of the app: what still waits runs once", () =>
	journey(
		context,
		"stop-keeps-queue-restart",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			app.model.hold(LONG);
			app.model.hold(FIRST);
			await app.send(LONG);
			await until("the long turn", async () => asked(app, LONG) > 0);
			await app.send(FIRST);
			await app.send(SECOND);
			await until("two waiting", async () => (await waiting(app.c))[0] === 2);
			await pressStop(app.c);
			await until("the first one's own turn", async () =>
				Boolean(asked(app, FIRST)),
			);
			await app.restart();
			await app.openThread(chatId);
			await app.waitForReply(chatId, SECOND, 45_000);
			await delay(5000);
			expect([asked(app, FIRST), asked(app, SECOND)]).toEqual([1, 1]);
			for (const text of [LONG, FIRST, SECOND])
				expect(await shows(app.c, text), `${text}: shown once`).toBe(true);
			await clean(app);
		},
		{ repos: ["queue-app"], claudeCode: true },
	));

test("Stop while the turn is still starting keeps the message waiting behind it", () =>
	journey(
		context,
		"stop-keeps-queue-starting",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			await app.send(`${LONG} ${CLAUDE_SLOW_START}`);
			await app.send(FIRST);
			await pressStop(app.c);
			await app.waitForReply(chatId, FIRST, 45_000);
			expect(asked(app, LONG), "stopped before it asked the model").toBe(0);
			expect(asked(app, FIRST)).toBe(1);
			await clean(app);
		},
		{ repos: ["queue-app"], claudeCode: true },
	));

test("Stop on a background command's row leaves the running turn and the queue alone", () =>
	journey(
		context,
		"stop-keeps-queue-command",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			const server = `Start the dev server ${CLAUDE_DEV_SERVER}`;
			await app.send(server);
			await app.waitForState(chatId, "idle", 30_000);
			const summary = `document.querySelector('.agent-panel .agent-panel-summary')`;
			await until("the command", () =>
				app.c.eval<boolean>(
					`/background running/i.test(${summary}?.textContent ?? '')`,
					false,
				),
			);
			const release = app.model.hold(LONG);
			await app.send(LONG);
			await until("the long turn", async () => asked(app, LONG) > 0);
			await app.send(FIRST);
			await until("one waiting", async () => (await waiting(app.c))[0] === 1);
			await app.c.eval(`${summary}.click()`, false);
			const ROW = `document.querySelector('.agent-panel .agent-row-stop')`;
			await until("Stop on its row", () =>
				app.c.eval<boolean>(`Boolean(${ROW})`, false),
			);
			await app.c.eval(`${ROW}.click()`, false);
			await delay(4000);
			expect(await waiting(app.c), "still waiting").toEqual([1, 1, 1]);
			expect(asked(app, FIRST)).toBe(0);
			release();
			await app.waitForReply(chatId, LONG);
			await app.waitForReply(chatId, FIRST);
			expect(asked(app, FIRST)).toBe(1);
			await clean(app);
		},
		{ repos: ["queue-app"], claudeCode: true },
	));

test("Stop on a chat whose helper runs stops the helper and keeps the message waiting in the chat", () =>
	journey(
		context,
		"stop-keeps-queue-helper",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Check the readme with a helper";
			const brief = "HELPER-BRIEF-HELD";
			const release = app.model.hold(brief);
			try {
				// (Not the Super agent's wake, which quotes the message.)
				app.model.script = (request) =>
					request.lastUser.includes("ytimesy-child-event:")
						? undefined
						: request.lastUser.includes(ask) &&
								!request.lastUser.includes(brief) &&
								request.toolsSince === 0
							? {
									tool: {
										name: "agent",
										input: {
											role: "researcher",
											title: "Read the readme",
											brief: `${brief}: read the readme.`,
										},
									},
								}
							: request.lastUser.includes(ask) && request.toolsSince === 1
								? { tool: { name: "bash", input: { command: "sleep 20" } } }
								: undefined;
				const { chatId } = await app.startChat(ask);
				await until("the helper", async () => asked(app, brief) > 0, 60_000);
				await app.send(FIRST);
				await until("one waiting", async () => (await waiting(app.c))[0] === 1);
				await pressStop(app.c);
				await app.waitForReply(chatId, FIRST, 45_000);
				release();
				await delay(5000);
				expect(asked(app, FIRST)).toBe(1);
				// The helper went with the Stop: it reports nothing, so nothing wakes the chat.
				expect(asked(app, "finished:")).toBe(0);
				await clean(app);
			} finally {
				release();
			}
		},
		{ repos: ["queue-app"] },
	));

for (const source of ["anthropic", "claude-code"] as const)
	test(`Send now and then Stop at once (${source === "anthropic" ? "a key" : "Claude Code"}): the message no turn read yet runs once, first`, () =>
		journey(
			context,
			`stop-after-send-now-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				const ask = "Run the slow command";
				app.model.script = (request) =>
					request.lastUser.includes(ask) && request.toolsSince === 0
						? {
								tool: {
									name: source === "claude-code" ? "Bash" : "bash",
									input: { command: "sleep 8" },
								},
							}
						: undefined;
				await app.send(ask);
				await until("the command", async () => asked(app, ask) > 0);
				await app.send(FIRST);
				await app.send(SECOND);
				await until("two waiting", async () => (await waiting(app.c))[0] === 2);
				await app.c.eval(
					`[...document.querySelectorAll('button[aria-label="Send queued message"]')].at(-1).click()`,
					false,
				);
				await delay(500);
				await pressStop(app.c);
				await app.waitForReply(chatId, SECOND, 45_000);
				await app.waitForReply(chatId, FIRST, 45_000);
				await delay(3000);
				expect([asked(app, SECOND), asked(app, FIRST)]).toEqual([1, 1]);
				const at = (text: string) =>
					app.model.requests.findIndex((r) => r.lastUser.includes(text));
				expect(at(SECOND), "the one sent now goes first").toBeLessThan(
					at(FIRST),
				);
				for (const text of [ask, FIRST, SECOND])
					expect(await shows(app.c, text), `${text}: shown once`).toBe(true);
				await clean(app);
			},
			{ repos: ["queue-app"], claudeCode: source === "claude-code" },
		));
