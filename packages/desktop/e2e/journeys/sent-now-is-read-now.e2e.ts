import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";

const context = inject("e2e");

// The owner's bar for steering (2026-12-23): a message sent to a working thread
// is read by the turn that runs, at whatever moment it comes; it never waits
// for the turn to end, is never lost and never read twice. Each test prints how
// long the model took to read it.

const SEND = `document.querySelector('button[aria-label="Send queued message"]')`;

async function until<T>(
	what: string,
	probe: () => T | undefined | false | Promise<T | undefined | false>,
	ms = 45_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(50);
	}
}

/**
 * The model writes its answer to `ask` until the returned function is called,
 * unless the request also has the message sent meanwhile. (Not `model.hold`: our
 * own loop sends both as one user message, which a hold of the first would keep.)
 */
function writes(app: Desktop, ask: string, sent: string, first?: string) {
	let done: () => void = () => undefined;
	const until = new Promise<void>((resolve) => {
		done = resolve;
	});
	const before = app.model.script;
	app.model.script = (asked) =>
		asked.lastUser.includes(ask) && !asked.allUserText.includes(sent)
			? {
					text: `Echo: ${ask}`,
					until,
					...(first ? { first: { text: first, when: Promise.resolve() } } : {}),
				}
			: before?.(asked);
	return done;
}

/** The message goes behind the running turn; the person presses Send on it. */
async function sendNow(app: Desktop, ...messages: string[]) {
	for (const message of messages) {
		app.model.sent.add(message);
		await app.send(message);
		await until("the waiting message", () =>
			app.c.eval<boolean>(
				`document.body.innerText.includes(${JSON.stringify(message)}) && Boolean(${SEND})`,
				false,
			),
		);
		await app.c.eval(`${SEND}.click()`, false);
	}
	return Date.now();
}

/** The thread's first request that carries the message, and the seconds it took. */
async function readBy(app: Desktop, message: string, sentAt: number) {
	const request = await until(`the model reading "${message}"`, () =>
		app.model.requests.find(
			(asked) =>
				asked.allUserText.includes(message) &&
				!asked.lastUser.includes("ytimesy-child-event:"),
		),
	);
	return { request, seconds: (Date.now() - sentAt) / 1000 };
}
const report = (
	route: string,
	sender: string,
	moment: string,
	seconds: number,
	same: boolean,
) =>
	console.info(
		`STEER | ${route} | ${sender} | ${moment} | ${seconds.toFixed(1)} s | same turn: ${same ? "yes" : "no"}`,
	);

async function clean(app: Desktop) {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts).toEqual([]);
	expect(pageErrors).toEqual([]);
}

for (const source of ["anthropic", "claude-code"] as const) {
	const claude = source === "claude-code";
	const route = claude ? "Claude Code" : "our loop";

	test(`Send now (${route}): read while the model writes, as its answer ends, and several in a row after a command`, () =>
		journey(
			context,
			`sent-now-is-read-now-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");

				// While it writes: the call is still open when the message is read.
				const long = "Explain it all";
				const writing = "Only the short version";
				const begun = "First, the folder has a shop in it.";
				const open = writes(app, long, writing, begun);
				await app.send(long);
				await until("the long answer", () =>
					Boolean(app.model.requestsFor(long).length),
				);
				const reads = () =>
					app.c.eval<string>("document.body.innerText", false);
				await until("its first words", async () =>
					(await reads()).includes(begun),
				);
				await delay(1_000);
				const first = await readBy(app, writing, await sendNow(app, writing));
				report(route, "Send now", "while writing", first.seconds, true);
				expect(first.seconds).toBeLessThan(5);
				expect(first.request.allUserText).toContain(long);
				await app.waitForReply(chatId, writing);
				await app.waitForState(chatId, "idle", 15_000);
				open();
				expect(app.model.requestsFor(writing), "read once").toHaveLength(1);
				expect(
					await app.c.eval<string>("document.body.innerText", false),
				).not.toContain(`Echo: ${long}`);
				// What the person was reading stays, before the message that cut it,
				// and the model is told how far it came.
				const kept = await reads();
				expect(kept.split(begun), "kept once").toHaveLength(2);
				expect(kept.indexOf(begun)).toBeLessThan(kept.lastIndexOf(writing));
				// (Claude Code keeps its own cut words in its session.)
				if (!claude)
					expect(first.request.allUserText).toContain("cut off there");

				// As the answer ends: this turn or the next, at once and once.
				const ending = "Nearly done";
				const late = "One last thing to add";
				const end = writes(app, ending, late);
				await app.send(ending);
				await until("the last answer", () =>
					Boolean(app.model.requestsFor(ending).length),
				);
				await delay(1_000);
				app.model.sent.add(late);
				await app.send(late);
				await until("Send now", () =>
					app.c.eval<boolean>(`Boolean(${SEND})`, false),
				);
				end();
				await app.c.eval(`${SEND}?.click()`, false);
				const last = await readBy(app, late, Date.now());
				report(
					route,
					"Send now",
					"as the answer ends",
					last.seconds,
					!(
						await app.c.eval<string>("document.body.innerText", false)
					).includes(`Echo: ${ending}`),
				);
				expect(last.seconds).toBeLessThan(10);
				await app.waitForReply(chatId, late);
				await app.waitForState(chatId, "idle", 15_000);
				expect(app.model.requestsFor(late), "read once").toHaveLength(1);

				// During a command: left alone; both are read right after it, in order.
				const work = "Run the six commands";
				let ran = 0;
				app.model.script = (asked) => {
					if (
						!asked.allUserText.includes(work) ||
						asked.allUserText.includes("Then stop after this one")
					)
						return undefined;
					ran++;
					return {
						tool: {
							name: claude ? "Bash" : "bash",
							input: { command: "sleep 6" },
						},
					};
				};
				await app.send(work);
				await until("the first command", () => ran === 1);
				await delay(1_500);
				const sentAt = await sendNow(
					app,
					"Say PELICAN",
					"Then stop after this one",
				);
				const both = await readBy(app, "Then stop after this one", sentAt);
				report(
					route,
					"Send now",
					"two during a 6 s command",
					both.seconds,
					true,
				);
				expect(both.seconds).toBeLessThan(7);
				expect(both.request.allUserText).toMatch(
					/Run the six commands[\s\S]*Say PELICAN[\s\S]*Then stop after this one/,
				);
				expect(ran, "no other command ran first").toBe(1);
				await app.waitForState(chatId, "idle", 30_000);
				// Shown where they were read: before the answer.
				const text = await app.c.eval<string>("document.body.innerText", false);
				const at = [
					"Say PELICAN",
					"Then stop after this one",
					"Echo: Then stop after this one",
				].map((line) => text.lastIndexOf(line));
				expect(at[0]).toBeGreaterThan(text.lastIndexOf(work));
				expect(at[2]).toBeGreaterThan(at[0] as number);
				await clean(app);
			},
			{ repos: ["shop-app"], claudeCode: claude },
		));

	test(`Send now (${route}): what the agent did before the message stays in view while it goes on`, () =>
		journey(
			context,
			`sent-now-keeps-progress-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const work = "Look around the shop";
				const steer = "Only the front door";
				// (The stand-in Claude Code ends only a plain "sleep N".)
				const marker = "sleep 5";
				let finish: () => void = () => undefined;
				const held = new Promise<void>((resolve) => {
					finish = resolve;
				});
				let ran = 0;
				app.model.script = (asked) => {
					if (!asked.allUserText.includes(work)) return undefined;
					if (asked.allUserText.includes(steer))
						return {
							text: "The front door is fine.",
							until: held,
							first: { text: "On it now.", when: Promise.resolve() },
						};
					ran++;
					return {
						tool: {
							name: claude ? "Bash" : "bash",
							input: { command: marker },
						},
					};
				};
				const { chatId } = await app.startChat(work, { source });
				await until("the command", () => ran === 1);
				const feed = () =>
					app.c.eval<{ worked: number; text: string }>(
						`({ worked: document.querySelectorAll('details.session-work').length, text: document.body.innerText })`,
						false,
					);
				await until("the command in the feed", async () =>
					(await feed()).text.includes(marker),
				);
				await sendNow(app, steer);
				await until("the agent going on", async () =>
					(await feed()).text.includes("On it now."),
				);
				const during = await feed();
				expect(during.text, "its command stays").toContain(marker);
				expect(during.worked, "nothing folded while it works").toBe(0);
				finish();
				await app.waitForState(chatId, "idle", 30_000);
				await until(
					"the finished turn folded",
					async () => (await feed()).worked > 0,
				);
				await clean(app);
			},
			{ repos: ["shop-app"], claudeCode: claude },
		));

	test(`the Super agent's steer (${route}) is read while the thread's model writes`, () =>
		journey(
			context,
			`steer-while-writing-${source}`,
			async (app) => {
				const project = await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				const long = "Explain it all";
				const tell = "Tell the working thread to be brief";
				const steer = "Correction: only the short version";
				const open = writes(app, long, steer);
				await app.send(long);
				await until("the long answer", () =>
					Boolean(app.model.requestsFor(long).length),
				);
				let sentAt = 0;
				const byAgent = (asked: ModelRequest) => asked.lastUser.includes(tell);
				app.model.sent.add(steer);
				const thread = app.model.script;
				app.model.script = (asked) => {
					if (!byAgent(asked)) return thread?.(asked);
					if (asked.toolsSince !== 0) return { text: "Told it." };
					sentAt = Date.now();
					return {
						tool: {
							name: "message_thread",
							input: { id: chatId, text: steer, mode: "steer" },
						},
					};
				};
				await until("the project's Super agent", async () =>
					(await app.superAgentRows()).some(
						(row) => row.projectId === project.id && !row.pending,
					),
				);
				await app.openSuperAgent(project.id);
				await app.pickModel(0, source);
				await app.send(tell);
				await until("the steer", () => sentAt);
				const read = await until("the thread reading the steer", () =>
					app.model.requestsFor(steer).at(0),
				);
				const seconds = (Date.now() - sentAt) / 1000;
				report(route, "Super agent", "while writing", seconds, true);
				expect(seconds).toBeLessThan(5);
				expect(read.allUserText).toContain(long);
				const told = await until("message_thread's result", () =>
					app.model.requests.find(
						(asked) => byAgent(asked) && asked.toolsSince === 1,
					),
				);
				expect(told.lastToolResult).toContain("STEERED");
				await app.openThread(chatId);
				await app.waitForReply(chatId, steer, 45_000);
				open();
				expect(app.model.requestsFor(steer), "read once").toHaveLength(1);
				await clean(app);
			},
			{ repos: ["shop-app"], claudeCode: claude },
		));
}
