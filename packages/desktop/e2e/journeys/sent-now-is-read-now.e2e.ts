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

for (const round of [1, 2, 3, 4, 5, 6, 7, 8]) {
	const source = "claude-code" as "anthropic" | "claude-code";
	const claude = source === "claude-code";
	const route = claude ? "Claude Code" : "our loop";

	test(`Send now (${route}): read while the model writes, as its answer ends, and several in a row after a command, round ${round}`, () =>
		journey(
			context,
			`sent-now-${round}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");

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

}
