/**
 * The window comes to rest after it opens, also on a computer short of
 * memory or processor. React attaches to the server's HTML piece by piece,
 * and a piece it attaches to "when idle" gives its first updates that same
 * lowest priority: while anything keeps the page drawing they wait, every
 * redraw rebuilds the open chat as a new object, the message box answers
 * each with more updates, and the window never rests again (it froze a
 * person's window for minutes on 2026-12-26).
 */
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

test("a window opened on a slow computer comes to rest", () =>
	journey(
		context,
		"window-settles",
		async (app) => {
			const { chatId } = await app.startChatInAddedFolder("Hello there", {
				source: "claude-code",
				model: 1,
			});
			await app.waitForReply(chatId, "Hello there");
			await app.c.send("Performance.enable");
			const seen: { slowed: number; busy: number }[] = [];
			for (const slowed of [1, 6, 6, 12]) {
				await app.c.send("Emulation.setCPUThrottlingRate", { rate: slowed });
				await reloaded();
				await app.openThread(chatId);
				await app.c.send("Emulation.setCPUThrottlingRate", { rate: 1 });
				await delay(1_000);
				const before = await busySeconds();
				await delay(1_500);
				const busy = (await busySeconds()) - before;
				seen.push({ slowed, busy });
			}
			// Nobody touches it and nothing runs: it has next to nothing to do.
			expect(seen.filter((one) => one.busy > 0.7)).toEqual([]);

			/** Loads the page again, until the new one is there to click. */
			async function reloaded() {
				await app.c.eval("window.__before = true", false);
				await app.c.send("Page.reload");
				const end = Date.now() + 30_000;
				while (Date.now() < end) {
					const there = await app.c
						.eval<boolean>(
							"!window.__before && !!document.querySelector('.composer-input')",
							false,
						)
						.catch(() => false);
					if (there) return;
					await delay(100);
				}
				throw new Error("The page did not load again within 30 s");
			}
			async function busySeconds() {
				const { metrics } = await app.c.send<{
					metrics: { name: string; value: number }[];
				}>("Performance.getMetrics");
				return metrics.find((one) => one.name === "TaskDuration")?.value ?? 0;
			}
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
