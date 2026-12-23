import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// Run on the person's real Claude Code login (E2E_REAL_CLAUDE=<cli path>), in
// a profile and a folder of its own: what the scripted CLI only imitates. A
// dev server left running with a message waiting, Send now in the middle of a
// turn, a Stop that keeps the queue, and the message after a stopped server.
const real = process.env.E2E_REAL_CLAUDE;
const REAL_BIN = real && real !== "1" ? real : "/opt/homebrew/bin/claude";
const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
const SEND = `document.querySelector('button[aria-label="Send queued message"]')`;

async function until(what: string, check: () => Promise<boolean>, ms = 90_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(250);
	}
}
const listening = (port: number) =>
	new Promise<boolean>((answer) => {
		const socket = connect({ port, host: "127.0.0.1" });
		socket.once("connect", () => {
			socket.destroy();
			answer(true);
		});
		socket.once("error", () => answer(false));
	});
/** How many of Claude's own replies hold the word (the person's messages hold it too). */
const said = (app: Desktop, word: string) =>
	app.c.eval<number>(
		`[...document.querySelectorAll('[data-role=assistant]')].filter((e) => e.innerText.includes(${JSON.stringify(word)})).length`,
		false,
	);
const waiting = (app: Desktop) =>
	app.c.eval<number>(
		`document.querySelectorAll('button[aria-label="Send queued message"]').length`,
		false,
	);
const running = (app: Desktop) =>
	app.c.eval<boolean>(`Boolean(${STOP}?.getClientRects().length)`, false);
const stop = async (app: Desktop) => {
	await until("Stop", () => running(app));
	await app.c.eval(`${STOP}.click()`, false);
};

test.skipIf(!real)(
	"real Claude Code: a dev server left running, Send now, a Stop that keeps the queue, and the message after a stopped server",
	async () => {
		const profile = join(context.root, "profile-real-claude-stop");
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			"stop-keeps-queue-real",
			async (app) => {
				const t0 = Date.now();
				const note = (line: string) =>
					console.log(
						`[real] ${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`,
					);
				const { chatId } = await app.startChatInAddedFolder(
					"Reply with exactly: READY",
					{ source: "claude-code" },
				);
				await until("READY", async () => (await said(app, "READY")) > 0);
				await app.waitForState(chatId, "idle", 60_000);
				let model = "";
				for (let at = 0; at < 8 && !/haiku/i.test(model); at++)
					model = await app.pickModel(at, "claude-code");
				note(`model ${model}`);

				// 1. A dev server left running, a message waiting behind the turn.
				const port = 20_000 + Math.floor(Math.random() * 20_000);
				await app.send(
					`Use the Bash tool with run_in_background true to run: python3 -m http.server ${port} --bind 127.0.0.1. Then run in the foreground: sleep 6. Then reply with exactly: SERVER-UP`,
				);
				await until("the server", () => listening(port));
				await app.send("Reply with exactly: QUEUED-RAN");
				await until("one waiting", async () => (await waiting(app)) === 1);
				note("queued behind the server's turn");
				await until(
					"QUEUED-RAN",
					async () => (await said(app, "QUEUED-RAN")) > 0,
				);
				await until("not running", async () => !(await running(app)));
				await app.waitForState(chatId, "idle", 20_000);
				expect(await said(app, "SERVER-UP")).toBe(1);
				expect(await said(app, "QUEUED-RAN")).toBe(1);
				expect(await listening(port), "the server lives on").toBe(true);
				await app.shot("real-1-server");
				note("1 ok: the queued message ran, the server still runs");

				// 2. Send now, in the middle of a turn.
				await app.send(
					"Run in the foreground: sleep 12. I will send you a fruit while it runs. Then reply with exactly GOT- and that fruit in capitals, or GOT-NOTHING if none came.",
				);
				await until("the turn", () => running(app));
				await delay(5000);
				await app.send("The fruit is papaya");
				await until("Send now", () =>
					app.c.eval<boolean>(`Boolean(${SEND})`, false),
				);
				await app.c.eval(`${SEND}.click()`, false);
				await until(
					"GOT-PAPAYA",
					async () => (await said(app, "GOT-PAPAYA")) > 0,
				);
				await app.waitForState(chatId, "idle", 30_000);
				expect(await said(app, "GOT-NOTHING")).toBe(0);
				expect(await waiting(app)).toBe(0);
				await app.shot("real-2-send-now");
				note("2 ok: the running turn read it");

				// 3. Stop keeps the queue.
				await app.send(
					"Run in the foreground: sleep 45. Then reply with exactly: LONG-DONE",
				);
				await until("the turn", () => running(app));
				await delay(5000);
				await app.send("Do not run anything. Reply with exactly: KEPT-ONE");
				await app.send("Do not run anything. Reply with exactly: KEPT-TWO");
				await until("two waiting", async () => (await waiting(app)) === 2);
				await stop(app);
				note("stopped with two waiting");
				await until("KEPT-ONE", async () => (await said(app, "KEPT-ONE")) > 0);
				await until("KEPT-TWO", async () => (await said(app, "KEPT-TWO")) > 0);
				await app.waitForState(chatId, "idle", 30_000);
				await delay(4000);
				expect(await said(app, "KEPT-ONE")).toBe(1);
				expect(await said(app, "KEPT-TWO")).toBe(1);
				expect(await said(app, "LONG-DONE")).toBe(0);
				expect(await waiting(app)).toBe(0);
				await app.shot("real-3-stop-keeps-queue");
				note("3 ok: both ran once, in order");

				// 4. The first message after a turn stopped with its server running.
				const second = port + 1;
				await app.send(
					`Use the Bash tool with run_in_background true to run: python3 -m http.server ${second} --bind 127.0.0.1. Then run in the foreground: sleep 45. Then reply with exactly: SECOND-UP`,
				);
				await until("the second server", () => listening(second));
				await delay(2000);
				await stop(app);
				await app.waitForState(chatId, "idle", 30_000);
				await until(
					"the second server gone",
					async () => !(await listening(second)),
					20_000,
				);
				await app.send("Do not run anything. Reply with exactly: AFTER-STOP");
				await until(
					"AFTER-STOP",
					async () => (await said(app, "AFTER-STOP")) > 0,
				);
				await app.waitForState(chatId, "idle", 30_000);
				expect(await said(app, "AFTER-STOP")).toBe(1);
				expect(await said(app, "SECOND-UP")).toBe(0);
				await app.shot("real-4-after-stopped-server");
				note("4 ok: answered");

				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["notes-app"], realClaude: REAL_BIN },
		);
	},
	600_000,
);
