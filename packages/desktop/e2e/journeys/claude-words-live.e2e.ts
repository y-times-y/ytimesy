import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// Claude Code on this computer: a long answer showed nothing until it was
// finished. Its words are in the thread as they arrive, as our own agent's are,
// once, in order with its commands; a Stop keeps what was written; a helper
// that runs Claude Code shows its words too.

const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
const page = (app: Desktop) =>
	app.c.eval<string>("document.body.innerText", false);
const count = (text: string, part: string) => text.split(part).length - 1;

async function until(what: string, probe: () => Promise<boolean> | boolean) {
	const end = Date.now() + 45_000;
	while (!(await probe())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(50);
	}
}

/** An answer whose first words come at once and whose rest waits for `finish`. */
function longAnswer(first: string, rest: string) {
	let finish: () => void = () => undefined;
	const until = new Promise<void>((done) => {
		finish = done;
	});
	return {
		finish: () => finish(),
		reply: {
			text: `${first}${rest}`,
			until,
			first: { text: first, when: Promise.resolve() },
		},
	};
}

test("Claude Code's words show as they are written, once and in order; a Stop keeps them", () =>
	journey(
		context,
		"claude-words-live",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");

			// After a command: first the command, then the words, while it writes.
			const ask = "Check it and explain";
			const begun = "The shop has two shelves";
			const answer = longAnswer(begun, " and one door.");
			app.model.script = (asked) => {
				if (!asked.lastUser.includes(ask)) return undefined;
				return asked.toolsSince
					? answer.reply
					: { tool: { name: "Bash", input: { command: "sleep 1" } } };
			};
			await app.send(ask);
			await until("the first words", async () =>
				(await page(app)).includes(begun),
			);
			expect(await page(app), "not finished yet").not.toContain("one door");
			await app.shot("claude-words-live-writing");
			answer.finish();
			await until("the whole answer", async () =>
				(await page(app)).includes(`${begun} and one door.`),
			);
			await app.waitForState(chatId, "idle", 15_000);
			await delay(1_000);
			const done = await page(app);
			expect(count(done, begun), "shown once").toBe(1);
			expect(done.indexOf(begun)).toBeGreaterThan(done.lastIndexOf(ask));

			// Stopped in the middle: what was written stays, also after a reload.
			const stopAsk = "Explain it all again";
			const cut = "It opens at nine";
			const stopped = longAnswer(cut, " and closes at five.");
			app.model.script = (asked) =>
				asked.lastUser.includes(stopAsk) ? stopped.reply : undefined;
			await app.send(stopAsk);
			await until("the words to stop", async () =>
				(await page(app)).includes(cut),
			);
			await app.c.eval(`${STOP}?.click()`, false);
			await app.waitForState(chatId, "idle", 20_000);
			stopped.finish();
			expect(count(await page(app), cut), "kept once").toBe(1);
			await app.reload();
			if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
			await until("the words after a reload", async () =>
				(await page(app)).includes(cut),
			);
			const text = await page(app);
			expect(count(text, cut)).toBe(1);
			expect(count(text, begun)).toBe(1);
			expect(text).not.toContain("closes at five");

			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));

test("a helper that runs Claude Code shows its words as they are written", () =>
	journey(
		context,
		"claude-words-live-helper",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Look at the shop with a helper";
			const brief = "LIVE-HELPER-BRIEF";
			const begun = "The helper sees two shelves";
			const answer = longAnswer(begun, " and one door.");
			app.model.script = (asked) => {
				if (asked.lastUser.includes(brief) && !asked.lastUser.includes(ask))
					return answer.reply;
				if (asked.lastUser.includes(ask) && !asked.toolsSince)
					return {
						tool: {
							name: "mcp__ytimesy__agent",
							input: {
								role: "researcher",
								title: "Look at the shop",
								brief: `${brief}: look at the shop.`,
							},
						},
					};
				return undefined;
			};
			const { chatId } = await app.startChat(ask, { source: "claude-code" });
			await until("the helper at work", () =>
				app.model.requests.some(
					(asked) =>
						asked.lastUser.includes(brief) && !asked.lastUser.includes(ask),
				),
			);
			const row = `[...document.querySelectorAll('.agent-row')].find((row) => row.textContent.includes('Look at the shop'))`;
			await until("the helper's row", () =>
				app.c.eval<boolean>(`Boolean(${row})`, false),
			);
			await app.c.eval(`${row}.click()`, false);
			await until("the helper's first words", async () =>
				(await page(app)).includes(begun),
			);
			expect(await page(app)).not.toContain("one door");
			await app.shot("claude-words-live-helper");
			answer.finish();
			await until("the helper's whole answer", async () =>
				(await page(app)).includes(`${begun} and one door.`),
			);
			await app.waitForState(chatId, "idle", 60_000);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
