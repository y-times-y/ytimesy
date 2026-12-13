import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";

const context = inject("e2e");

// A thread in a project on this computer starts or settles (finished, needs
// the person, failed): the project's Super agent on the computer is woken at once,
// without the person doing anything, and answers from what the thread said
// (docs/design/local-first-chats.md, 3.7: "the wakes become local events").
// The cloud's crew wakes a cloud project's Super agent; nothing woke the
// computer's until these journeys.

/** The opening line of every wake the Super agent reads (src/domain/child-task-activity.ts). */
const WAKE = "Something changed in this project's threads.";

const isWake = (request: ModelRequest) =>
	request.lastUser.includes(WAKE) && !request.sawToolResult;

/** Waits up to `ms` for the scripted model to get a wake that says `text` (any wake without); the wakes so far. */
async function wakes(app: Desktop, text = "", ms = 60_000) {
	const end = Date.now() + ms;
	const says = (request: ModelRequest) =>
		isWake(request) && request.lastUser.includes(text);
	while (Date.now() < end && !app.model.requests.some(says)) await delay(300);
	return app.model.requests.filter(says);
}

/**
 * The Super agent's model answers a wake from the wake's own words: it quotes
 * the thread's line back, so its reply shows it read what the thread said.
 */
function superAgentReadsWakes(app: Desktop) {
	const previous = app.model.script;
	app.model.script = (request) => {
		if (isWake(request)) {
			const line =
				request.lastUser
					.split("\n")
					.find((l) => l.startsWith('- "'))
					?.slice(2) ?? "no thread line";
			return { text: `Super agent read: ${line}` };
		}
		return previous?.(request);
	};
}

/** The Super agent's chat, opened from its sidebar row: its messages as the page shows them. */
async function superAgentChat(app: Desktop, projectId: string, text: string) {
	await app.openSuperAgent(projectId);
	const end = Date.now() + 30_000;
	let history = await app.history();
	while (
		Date.now() < end &&
		!history.some((m) => m.role === "assistant" && m.text.includes(text))
	) {
		await delay(500);
		history = await app.history();
	}
	return history;
}

test("a thread in a project on this computer finishes: its Super agent is woken on its own and answers from the thread's reply", () =>
	journey(
		context,
		"super-agent-wake-finished",
		async (app) => {
			const project = await app.addProjectFromFolder();
			superAgentReadsWakes(app);
			const thread = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(thread.chatId, "Write the release notes");
			// Nobody opens the Super agent or types to it.
			const woken = await wakes(
				app,
				'"Write the release notes" finished its turn',
			);
			expect(woken.length, "the Super agent was woken").toBeGreaterThan(0);
			const wake = woken[0]?.lastUser ?? "";
			expect(wake).toContain('"Write the release notes" finished its turn');
			// The wake carries what the thread said.
			expect(wake).toContain("Echo: Write the release notes");
			// It ran as the project's Super agent, on the computer's model list.
			const y2 = (await app.projects()).find(
				(p) => p.id === project.id,
			)?.y2ChatId;
			expect(y2).toBeTruthy();
			const history = await superAgentChat(
				app,
				project.id,
				'Super agent read: "Write the release notes" finished',
			);
			const answer = history.find(
				(m) =>
					m.role === "assistant" &&
					m.text.includes(
						'Super agent read: "Write the release notes" finished',
					),
			);
			expect(
				answer?.text,
				`the Super agent's answer in its chat: ${JSON.stringify(history)}`,
			).toContain("Echo: Write the release notes");
			expect(await app.path()).toBe(`/thread/${y2}`);
			// The wake is ytimesy's note to the Super agent, never shown as the person's message.
			expect(
				history.some((m) => m.role === "user" && m.text.includes(WAKE)),
				`no wake text as a message: ${JSON.stringify(history)}`,
			).toBe(false);
			// The start and the settle wake it (one wake when they come within a
			// second); the Super agent's own turns wake nothing.
			const settledWakes = app.model.requests.filter(isWake).length;
			expect(settledWakes).toBeLessThanOrEqual(2);
			await delay(5000);
			expect(app.model.requests.filter(isWake).length).toBe(settledWakes);
		},
		{ repos: ["shop-app"] },
	));

test("a thread in a project on this computer asks the person a question: its Super agent is woken with the question and its options", () =>
	journey(
		context,
		"super-agent-wake-needs-you",
		async (app) => {
			await app.addProjectFromFolder();
			app.model.script = (request) =>
				request.lastUser.includes("Pick the database") &&
				request.toolsSince === 0
					? {
							tool: {
								name: "ask_user",
								input: {
									questions: [
										{
											question: "Which database should the shop use?",
											options: [
												{ label: "Postgres (recommended)" },
												{ label: "SQLite" },
											],
										},
									],
								},
							},
						}
					: undefined;
			superAgentReadsWakes(app);
			const thread = await app.startChat("Pick the database", {
				folder: "shop-app",
			});
			await app.waitForState(thread.chatId, "idle", 60_000);
			const woken = await wakes(app, '"Pick the database" needs the person');
			const wake = woken[0]?.lastUser ?? "";
			expect(wake, "the Super agent was woken").not.toBe("");
			expect(wake).toContain('"Pick the database" needs the person');
			expect(wake).toContain("Which database should the shop use?");
			expect(wake).toContain("Postgres (recommended)");
		},
		{ repos: ["shop-app"] },
	));

test("a thread in a project on this computer fails: its Super agent is woken and told it failed", () =>
	journey(
		context,
		"super-agent-wake-failed",
		async (app) => {
			await app.addProjectFromFolder();
			app.model.script = (request) =>
				request.lastUser.includes("Deploy the preview") && !isWake(request)
					? { status: 400 }
					: undefined;
			superAgentReadsWakes(app);
			const thread = await app.startChat("Deploy the preview", {
				folder: "shop-app",
			});
			const end = Date.now() + 90_000;
			let state = "";
			while (Date.now() < end && state !== "failed" && state !== "idle") {
				state =
					(await app.chats()).find((chat) => chat.id === thread.chatId)
						?.state ?? "";
				await delay(500);
			}
			const woken = await wakes(app, '" failed');
			const wake = woken[0]?.lastUser ?? "";
			expect(wake, `the Super agent was woken (thread ${state})`).not.toBe("");
			expect(wake).toContain('"Deploy the preview" failed');
		},
		{ repos: ["shop-app"] },
	));

test("a thread finishes while the person talks to the Super agent: the wake waits behind its answer, never shows as a message, then runs", () =>
	journey(
		context,
		"super-agent-wake-busy",
		async (app) => {
			const project = await app.addProjectFromFolder();
			superAgentReadsWakes(app);
			const releaseThread = app.model.hold("Write the release notes");
			const thread = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForState(thread.chatId, "running", 30_000);
			// The thread's start woke the Super agent already (its own journey
			// below); its answer to that wake ends before the person asks.
			await wakes(app, "The person started");
			const y2Id = (await app.projects()).find((p) => p.id === project.id)
				?.y2ChatId as string;
			await app.waitForState(y2Id, "idle", 30_000);
			// The person asks the Super agent something; its answer takes a while.
			const releaseAnswer = app.model.hold("Summarize today");
			const y2Path = await app.openSuperAgent(project.id);
			await app.send("Summarize today");
			const y2 = y2Path.split("/thread/")[1] as string;
			await app.waitForState(y2, "running", 30_000);
			// The thread finishes meanwhile: its wake waits for the answer.
			releaseThread();
			await app.waitForState(thread.chatId, "idle", 30_000);
			await delay(3000);
			expect(
				(await wakes(app, '" finished its turn', 0)).length,
				"no wake while the Super agent answers",
			).toBe(0);
			const text = await app.c.eval<string>("document.body.innerText", false);
			expect(text, "the waiting wake is not shown").not.toContain(WAKE);
			expect(text).not.toContain("ytimesy-child-event");
			releaseAnswer();
			const woken = await wakes(app, '" finished its turn');
			expect(woken.length, "the wake ran after the answer").toBe(1);
			const history = await superAgentChat(
				app,
				project.id,
				"Super agent read:",
			);
			expect(
				history.some((m) => m.role === "user" && m.text.includes(WAKE)),
				`no wake text as a message: ${JSON.stringify(history)}`,
			).toBe(false);
			expect(
				history.filter((m) => m.role === "user").map((m) => m.text),
			).toEqual(["Summarize today"]);
		},
		{ repos: ["shop-app"] },
	));

test("a thread starts in a project on this computer: its Super agent is woken at once, while the thread still works, without the person doing anything", () =>
	journey(
		context,
		"super-agent-wake-started",
		async (app) => {
			await app.addProjectFromFolder();
			superAgentReadsWakes(app);
			const release = app.model.hold("Write the release notes");
			const thread = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForState(thread.chatId, "running", 30_000);
			const woken = await wakes(app, "The person started");
			const wake = woken[0]?.lastUser ?? "";
			expect(wake, "the Super agent was woken by the start").toContain(
				'The person started "Write the release notes" themselves (Write the release notes).',
			);
			// The thread is still working: the wake came from its start, not its end.
			expect(
				(await app.chats()).find((chat) => chat.id === thread.chatId)?.state,
			).toBe("running");
			expect(woken.length, "one wake for one start").toBe(1);
			release();
			await app.waitForState(thread.chatId, "idle", 30_000);
		},
		{ repos: ["shop-app"] },
	));
