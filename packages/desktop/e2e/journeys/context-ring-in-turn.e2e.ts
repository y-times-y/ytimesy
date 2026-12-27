import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");
const RING = `document.querySelector('.context-usage-trigger')?.getAttribute('aria-label') ?? 'no ring'`;

// The owner, 2026-12-26: while a turn ran the context ring said "No usage
// reported yet", and the number came back only when the turn ended.
for (const source of ["anthropic", "claude-code"] as const)
	test(`the context ring keeps its number while a turn runs (${source})`, () =>
		journey(
			context,
			`context-ring-in-turn-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				await app.waitForState(chatId, "idle", 15_000);
				const ring = () => app.c.eval<string>(RING, false);
				await delay(1_000);
				const before = await ring();
				expect(before).toMatch(/^Context: \d+% used$/);

				const work = "Run two commands";
				let ran = 0;
				app.model.script = (asked) => {
					if (!asked.lastUser.includes(work) || asked.toolsSince >= 2)
						return undefined;
					ran++;
					return {
						tool: {
							name: source === "claude-code" ? "Bash" : "bash",
							input: { command: "sleep 3" },
						},
					};
				};
				await app.send(work);
				const seen: string[] = [];
				for (
					const end = Date.now() + 5_500;
					Date.now() < end;
					await delay(50)
				) {
					const now = await ring();
					if (now !== seen.at(-1)) seen.push(now);
				}
				await app.shot(`context-ring-in-turn-${source}`);
				await app.waitForReply(chatId, work, 45_000);
				await app.waitForState(chatId, "idle", 15_000);
				seen.push(await ring());
				console.info(`RING | ${source} | ${before} | ${seen.join(" > ")}`);
				expect(ran).toBeGreaterThan(0);
				for (const label of seen) expect(label).toMatch(/^Context: \d+% used$/);
			},
			{ repos: ["ring-app"], claudeCode: source === "claude-code" },
		));
