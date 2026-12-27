import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");
const RING = `document.querySelector('.context-usage-trigger')?.getAttribute('aria-label') ?? 'no ring'`;

// The owner, 2026-12-26: while a turn ran the context ring said "No usage
// reported yet", and the number came back only when the turn ended. Claude Code
// says how large its window is only then.
test("the context ring keeps its number while a Claude Code turn runs, and a chat's first turn says the tokens used", () =>
	journey(
		context,
		"context-ring-in-turn",
		async (app) => {
			await app.addProjectFromFolder();
			const works = ["Run the first commands", "Run the next commands"];
			app.model.script = (asked) =>
				works.some((work) => asked.lastUser.includes(work)) &&
				asked.toolsSince < 2
					? { tool: { name: "Bash", input: { command: "sleep 3" } } }
					: undefined;
			/** What the ring said, in order, from now until the turn has run its first command. */
			const rings = async () => {
				const seen: string[] = [];
				for (
					const end = Date.now() + 5_000;
					Date.now() < end;
					await delay(50)
				) {
					const now = await app.c.eval<string>(RING, false);
					if (now !== seen.at(-1)) seen.push(now);
				}
				return seen;
			};
			const [first, next] = works as [string, string];
			const { chatId } = await app.startChat(first, { source: "claude-code" });
			expect((await rings()).at(-1), "the first turn").toBe("50K tokens used");
			await app.waitForReply(chatId, first, 45_000);
			await app.waitForState(chatId, "idle", 15_000);
			await delay(500);
			expect(await app.c.eval<string>(RING, false)).toBe("Context: 25% used");

			await app.send(next);
			const seen = await rings();
			await app.shot("context-ring-in-turn");
			expect(seen, "all through the second turn").toEqual([
				"Context: 25% used",
			]);
			await app.waitForReply(chatId, next, 45_000);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["ring-app"], claudeCode: true },
	));
