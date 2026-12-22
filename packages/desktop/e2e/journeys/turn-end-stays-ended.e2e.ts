import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

const STOP = `Boolean(document.querySelector('button.session-send[aria-label="Stop"]')?.getClientRects().length)`;

// Seen on CI (queued-message-shows): Stop came back after a turn on this
// computer had ended. While a turn runs, a read of the chat also asks the
// server for its waiting messages. When that answer came after the turn's end,
// the read still said "running" and put Stop back until the next read.
test("a turn that ended stays ended when a read from while it ran answers late", () =>
	journey(
		context,
		"turn-end-stays-ended",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?");
			await app.waitForReply(chatId, "What is in this folder?");
			let reply = () => {};
			const replying = new Promise<void>((done) => {
				reply = done;
			});
			const finish = app.model.hold("Check the notes", { replying });
			await app.send("Check the notes");
			await app.waitForState(chatId, "running", 30_000);
			// The page has read the running turn (every 2 s) before its reply begins:
			// the next read is new to it, and holds the turn's newest item.
			await delay(3000);
			reply();
			for (let i = 0; i < 100; i++) {
				if ((await app.history()).at(-1)?.text === "Echo:") break;
				await delay(50);
			}
			expect((await app.history()).at(-1)?.text, "the reply began").toBe(
				"Echo:",
			);
			// The server's waiting messages: the call that names only the chat.
			const slow = await app.delayRequestsWith('"k":["sessionId"]');
			for (let i = 0; i < 100 && slow.delayed() === 0; i++) await delay(100);
			expect(
				slow.delayed(),
				"a read waits for the server's waiting messages",
			).toBeGreaterThan(0);
			finish();
			await app.waitForState(chatId, "idle", 30_000);
			for (let i = 0; i < 50; i++) {
				if (!(await app.c.eval<boolean>(STOP, false))) break;
				await delay(100);
			}
			expect(await app.c.eval<boolean>(STOP, false), "the turn ended").toBe(
				false,
			);
			// The late answer lands: Stop does not come back, not even for a moment.
			await app.c.eval(
				`window.__stopBack = 0; new MutationObserver(() => { if (${STOP}) window.__stopBack++; }).observe(document.body, { subtree: true, childList: true, attributes: true })`,
				false,
			);
			await slow.release();
			await delay(3000);
			expect(
				await app.c.eval<number>("window.__stopBack", false),
				"Stop came back after the turn ended",
			).toBe(0);
		},
		{ repos: ["notes-app"] },
	));
