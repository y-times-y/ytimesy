import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { unexpectedFailures } from "../web";

const context = inject("e2e");

// The "visible failure" rule (harness.ts checkInvariants): any failed tool
// call or failure message a person could see fails a journey unless the
// journey declares it expected. Here a command fails on purpose: the page
// records it, it would fail the journey undeclared, and declared it does not.

test("a failed tool call the person sees is caught by the shared invariants, and passes only when the journey declares it", () =>
	journey(
		context,
		"visible-failures",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Run the failing check";
			app.model.script = (request) =>
				request.lastUser.includes(ask) && request.toolsSince === 0
					? {
							tool: {
								name: "bash",
								input: { command: "echo checking; exit 3" },
							},
						}
					: undefined;
			await app.startChat(ask);
			// The chat the page shows once the reply is in (a new chat's first
			// address can be replaced while it opens).
			const end = Date.now() + 60_000;
			while (
				!(await app.history()).some((m) => m.text.includes(`Echo: ${ask}`))
			)
				if (Date.now() > end) throw new Error("no reply to the failing check");
				else await delay(500);
			const chatId = (await app.path()).split("/thread/")[1] ?? "";
			await app.waitForState(chatId, "idle", 60_000);

			const undeclared = unexpectedFailures(await app.failuresSeen(), []);
			expect(undeclared, "the failed command is recorded").toEqual([
				expect.stringMatching(/^failed-commandExecution: /),
			]);
			// Declared (below), the same failure does not fail the journey.
			expect(
				unexpectedFailures(await app.failuresSeen(), [
					/^failed-commandExecution: /,
				]),
			).toEqual([]);

			// Kept across a reload: the page starts its recorder again.
			await app.reload();
			expect(
				unexpectedFailures(await app.failuresSeen(), []).length,
			).toBeGreaterThan(0);
		},
		{
			repos: ["shop-app"],
			expectedFailures: [/^failed-commandExecution: /],
		},
	));
