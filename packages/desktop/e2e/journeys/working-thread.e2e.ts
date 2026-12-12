import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// A person's report, fixed by pull request #324: a chat of this computer that
// was still working moved to "Recently finished" as soon as another chat opened.
test("a working chat stays under Working while another chat is open, and moves to Recently finished within seconds after it ends", () =>
	journey(
		context,
		"working-thread",
		async (app) => {
			// A chat on this computer in a folder they add from the composer; the
			// model keeps its turn running until the journey lets it go.
			const release = app.model.hold("Refactor the checkout");
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			expect(await app.groupOf(a.chatId)).toBe("working");

			// They open another chat while it works: it stays under Working, never
			// under Recently finished. (The list re-reads after the switch: the row
			// can be missing for a moment, so each check waits for it to be listed.)
			await app.openThread(await app.threadByTitle("Thread 1"));
			for (let i = 0; i < 4; i++) {
				let group = await app.groupOf(a.chatId);
				for (let wait = 0; group === null && wait < 10; wait++) {
					await delay(500);
					group = await app.groupOf(a.chatId);
				}
				expect(group, `check ${i + 1} while it works`).toBe("working");
				await delay(1500);
			}

			// It ends: within a few seconds it is under Recently finished.
			release();
			await app.waitForState(a.chatId, "idle", 30_000);
			const ended = Date.now();
			let group: string | null = null;
			while (Date.now() - ended < 15_000) {
				group = await app.groupOf(a.chatId);
				if (group === "done") break;
				await delay(500);
			}
			expect(group, "15 s after it ended").toBe("done");
		},
		{ repos: ["shop-app"] },
	));
