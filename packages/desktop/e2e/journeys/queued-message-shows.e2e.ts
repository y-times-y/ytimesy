import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_BACKGROUND_TASK,
	type Desktop,
	journey,
	pairBaseProfile,
} from "../harness";

const context = inject("e2e");

// The owner's report (beta.9): a message sent while a turn runs did not show in
// the transcript until the turn ended, and then still showed as waiting with a
// Send control instead of starting. A message sent mid-turn shows at once in the
// chat as waiting, and the moment the turn ends it starts by itself.

const SHOTS = process.env.E2E_SHOTS;
const BUBBLE_MS = 500;
const START_MS = 8000;

async function shot(app: Desktop, name: string) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{ format: "png" },
	);
	writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

const WAITING = `(() => { const t = document.body.innerText; return /Queued in this chat|Sending now/.test(t); })()`;
const SEND_CONTROL = `Boolean(document.querySelector('button[aria-label="Send queued message"]'))`;
const STOP = `Boolean(document.querySelector('button.session-send[aria-label="Stop"]')?.getClientRects().length)`;

async function midTurn(
	app: Desktop,
	chatId: string,
	route: string,
	/** Lets the app answer the first send, once the second message shows. */
	answer: () => void = () => {},
) {
	const first = `${route}: a long turn`;
	const queued = `${route}: sent while it runs`;
	const release = app.model.hold(first);
	await app.send(first);
	await app.waitForState(chatId, "running", 30_000);
	const shown = `document.body.innerText.includes(${JSON.stringify(queued)})`;
	app.model.sent.add(queued);
	const COMPOSER = `document.querySelector('textarea[placeholder^="Follow up"], textarea')`;
	for (let attempt = 0; ; attempt++) {
		await app.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
		await app.c.send("Input.insertText", { text: queued });
		await delay(250);
		if ((await app.c.eval<string>(`${COMPOSER}.value`, false)) === queued)
			break;
		expect(attempt, `${route}: the text reached the composer`).toBeLessThan(5);
	}
	const enter = Date.now();
	await app.c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
	});
	await app.c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
	});
	let bubbleMs = -1;
	while (Date.now() - enter < 6000) {
		if (await app.c.eval<boolean>(shown, false)) {
			bubbleMs = Date.now() - enter;
			break;
		}
		await delay(20);
	}
	console.log(`[e2e] ${route}: bubble ${bubbleMs} ms after Enter`);
	console.log(`[e2e] ${route}: page log ${JSON.stringify(app.consoleLines)}`);
	await shot(app, `${route}-01-mid-turn`);
	expect(
		bubbleMs,
		`${route}: the message shows mid-turn`,
	).toBeGreaterThanOrEqual(0);
	expect(
		bubbleMs,
		`${route}: shows within ${BUBBLE_MS} ms`,
	).toBeLessThanOrEqual(BUBBLE_MS);
	expect(
		await app.c.eval<boolean>(WAITING, false),
		`${route}: marked as waiting`,
	).toBe(true);
	expect(
		app.model.requestsFor(queued).length,
		`${route}: ran before the turn ended`,
	).toBe(0);
	answer();
	release();
	const ended = Date.now();
	let startMs = -1;
	while (Date.now() - ended < START_MS) {
		if (app.model.requestsFor(queued).length > 0) {
			startMs = Date.now() - ended;
			break;
		}
		await delay(20);
	}
	console.log(
		`[e2e] ${route}: queued turn started ${startMs} ms after the first turn was released`,
	);
	await shot(app, `${route}-02-started`);
	expect(
		startMs,
		`${route}: the queued message starts by itself`,
	).toBeGreaterThanOrEqual(0);
	await app.waitForReply(chatId, queued, 45_000);
	await delay(500);
	await shot(app, `${route}-03-final`);
	expect(
		await app.c.eval<boolean>(SEND_CONTROL, false),
		`${route}: Send control left`,
	).toBe(false);
	expect(
		await app.c.eval<boolean>(WAITING, false),
		`${route}: waiting marker left`,
	).toBe(false);
	expect(
		await app.c.eval<boolean>(STOP, false),
		`${route}: turn not running`,
	).toBe(false);
}

for (const source of ["anthropic", "claude-code"] as const) {
	test(`a chat on this computer (${source}): a message sent mid-turn shows at once as waiting and starts by itself`, () =>
		journey(
			context,
			`queued-shows-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				await midTurn(app, chatId, source);
			},
			{ repos: ["notes-app"], claudeCode: source === "claude-code" },
		));
}

// A chat the server also holds (the second person is not on the local-only
// rollout): a message sent mid-turn goes the server's way (its queue), and
// still shows at once as waiting and starts by itself when the turn ends.
for (const source of ["anthropic", "claude-code"] as const)
	test(`a chat the server also holds (${source}): a message sent mid-turn shows at once as waiting and starts by itself`, async () => {
		const profile = join(context.root, `profile-queued-${source}`);
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			`queued-shows-held-${source}`,
			async (app) => {
				const chat = await app.startChatInAddedFolder(
					"What is in this folder?",
					{ source },
				);
				await app.waitForReply(chat.chatId, "What is in this folder?");
				await midTurn(app, chat.chatId, `held-${source}`);
			},
			{
				repos: ["notes-app"],
				claudeCode: source === "claude-code",
				env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
			},
		);
	});

// Seen on a Mac runner: Enter did nothing and the text stayed in the box. The
// turn ran, but the app had not answered the page's send yet.
test("a chat on this computer, the app slow to answer: a message sent mid-turn shows at once as waiting and starts by itself", () =>
	journey(
		context,
		"queued-shows-slow-app",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?");
			await app.waitForReply(chatId, "What is in this folder?");
			const answer = app.holdAppSends();
			await midTurn(app, chatId, "slow app", answer);
		},
		{ repos: ["notes-app"], slowApp: true },
	));

// The same for a send through the server: here the first message's request is held.
test("a second message sent before the first one's send is answered shows at once and runs after it", async () => {
	const profile = join(context.root, "profile-queued-early");
	await pairBaseProfile(context, profile, context.cookie2);
	await journey(
		{ ...context, baseProfile: profile },
		"queued-shows-early",
		async (app) => {
			const { chatId } = await app.startChatInAddedFolder(
				"What is in this folder?",
				{ source: "claude-code" },
			);
			await app.waitForReply(chatId, "What is in this folder?");
			const first = "Check the notes";
			const second = "Then list the open ones";
			const slow = await app.delayRequestsWith(first);
			await app.send(first);
			await delay(500);
			expect(slow.delayed(), "the first message's send is held").toBe(1);
			app.model.sent.add(second);
			const BOX = `document.querySelector('textarea')`;
			await app.c.eval(`${BOX}.focus()`, false);
			await app.c.send("Input.insertText", { text: second });
			await delay(250);
			for (const type of ["rawKeyDown", "keyUp"])
				await app.c.send("Input.dispatchKeyEvent", {
					type,
					key: "Enter",
					code: "Enter",
					windowsVirtualKeyCode: 13,
				});
			await delay(BUBBLE_MS);
			expect(
				await app.c.eval<string>(`${BOX}.value`, false),
				"the message left the box",
			).toBe("");
			expect(
				(await app.history()).at(-1)?.text,
				"the second message shows",
			).toContain(second);
			await slow.release();
			await app.waitForReply(chatId, first);
			await app.waitForReply(chatId, second);
			expect(
				(await app.history())
					.filter((message) => message.role === "user")
					.map((message) => message.text),
				"each once, in order",
			).toEqual(["What is in this folder?", first, second]);
		},
		{
			repos: ["notes-app"],
			claudeCode: true,
			env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
		},
	);
});

// Claude Code leaves a task running in the background: its first answer is in
// the chat while the CLI stays alive. A message sent then shows at once as
// waiting, and starts by itself when the task ends (the turn really ends).
test("a chat the server also holds (Claude Code, a task left in the background): a message sent meanwhile shows at once as waiting and starts by itself after the task", async () => {
	const profile = join(context.root, "profile-queued-background");
	await pairBaseProfile(context, profile, context.cookie2);
	await journey(
		{ ...context, baseProfile: profile },
		"queued-shows-held-background",
		async (app) => {
			const release = app.model.hold("Background task finished");
			try {
				const ask = `Run the checks ${CLAUDE_BACKGROUND_TASK}`;
				const chat = await app.startChatInAddedFolder(ask, {
					source: "claude-code",
				});
				await delay(4000);
				await shot(app, "background-00-first-answer");
				const queued = "Sent while the task runs";
				app.model.sent.add(queued);
				const COMPOSER = `document.querySelector('textarea')`;
				for (let attempt = 0; ; attempt++) {
					await app.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
					await app.c.send("Input.insertText", { text: queued });
					await delay(250);
					if ((await app.c.eval<string>(`${COMPOSER}.value`, false)) === queued)
						break;
					expect(attempt).toBeLessThan(5);
				}
				const enter = Date.now();
				await app.c.send("Input.dispatchKeyEvent", {
					type: "rawKeyDown",
					key: "Enter",
					code: "Enter",
					windowsVirtualKeyCode: 13,
				});
				await app.c.send("Input.dispatchKeyEvent", {
					type: "keyUp",
					key: "Enter",
					code: "Enter",
					windowsVirtualKeyCode: 13,
				});
				const shown = `document.body.innerText.includes(${JSON.stringify(queued)})`;
				let bubbleMs = -1;
				while (Date.now() - enter < 6000) {
					if (await app.c.eval<boolean>(shown, false)) {
						bubbleMs = Date.now() - enter;
						break;
					}
					await delay(20);
				}
				console.log(`[e2e] background: bubble ${bubbleMs} ms after Enter`);
				await shot(app, "background-01-mid-turn");
				expect(
					bubbleMs,
					"the message shows while the task runs",
				).toBeGreaterThanOrEqual(0);
				expect(bubbleMs).toBeLessThanOrEqual(BUBBLE_MS);
				expect(
					await app.c.eval<boolean>(WAITING, false),
					"marked as waiting",
				).toBe(true);
				await delay(2000);
				expect(
					app.model.requestsFor(queued).length,
					"ran before the task ended",
				).toBe(0);
				release();
				const ended = Date.now();
				let startMs = -1;
				while (Date.now() - ended < 20_000) {
					if (app.model.requestsFor(queued).length > 0) {
						startMs = Date.now() - ended;
						break;
					}
					await delay(20);
				}
				console.log(
					`[e2e] background: queued turn started ${startMs} ms after the task ended`,
				);
				await shot(app, "background-02-started");
				expect(
					startMs,
					"the queued message starts by itself",
				).toBeGreaterThanOrEqual(0);
				await app.waitForReply(chat.chatId, queued, 45_000);
				await delay(500);
				await shot(app, "background-03-final");
				expect(
					await app.c.eval<boolean>(SEND_CONTROL, false),
					"Send control left",
				).toBe(false);
				expect(
					await app.c.eval<boolean>(WAITING, false),
					"waiting marker left",
				).toBe(false);
			} finally {
				release();
			}
		},
		{
			repos: ["notes-app"],
			claudeCode: true,
			env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
		},
	);
});
