import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// A Claude Code chat's ring opens the same card as our own agent's: what fills
// the context, where Claude Code compacts, and Compact now, which is Claude
// Code's own command (it says nothing itself, so the turn says it is done).

const RING = `document.querySelector('.context-usage-trigger')`;
const CARD = `(document.querySelector('.context-usage-popover')?.innerText ?? '')`;

async function until(what: string, probe: () => Promise<boolean>) {
	const end = Date.now() + 30_000;
	while (!(await probe())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(50);
	}
}

test("a Claude Code chat shows what fills its context, and compacts when asked", () =>
	journey(
		context,
		"claude-context-card",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			await app.waitForState(chatId, "idle", 15_000);

			const label = () =>
				app.c.eval<string>(`${RING}?.getAttribute('aria-label') ?? ''`, false);
			const card = () => app.c.eval<string>(CARD, false);
			await until("Claude Code's own count", async () =>
				(await label()).includes("53%"),
			);
			await app.c.eval(`${RING}.click()`, false);
			await until("the card", async () =>
				(await card()).includes("Compact now"),
			);
			const text = await card();
			expect(text).toContain("210K of 400K tokens");
			expect(text).toContain("Compacts here");
			expect(text).toContain("Commands and files");
			expect(text).toContain("about 140K");
			await app.shot("claude-context-card");

			await app.c.eval(
				`[...document.querySelectorAll('.context-usage-popover button')].find((b) => b.textContent.includes('Compact now')).click()`,
				false,
			);
			await until("the ring compacting", async () =>
				(await label()).startsWith("Compacting"),
			);
			await until("the turn's answer", () =>
				app.c.eval<boolean>(
					`document.body.innerText.includes('Compacted the conversation.')`,
					false,
				),
			);
			await app.waitForState(chatId, "idle", 15_000);
			await until("the smaller count", async () =>
				(await label()).includes("10%"),
			);
			await app.shot("claude-context-card-compacted");
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
