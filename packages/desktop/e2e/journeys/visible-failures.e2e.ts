import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { unexpectedFailures } from "../web";

const context = inject("e2e");

// The "visible failure" rule (harness.ts checkInvariants): any failed tool
// call or failure message a person could see fails a journey unless the
// journey declares it expected. Here the model refuses the turn (a 400), so
// the chat shows its error line: the page records it, it would fail the
// journey undeclared, and declared it does not.
//
// (A shell command that exits non-zero is not a failed tool call: the tool
// ran and told the agent its exit code, and the chat shows a finished
// command.)

test("a failure message the person sees is caught by the shared invariants, and passes only when the journey declares it", () =>
	journey(
		context,
		"visible-failures",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Run the failing check";
			app.model.script = (request) =>
				request.lastUser.includes(ask) ? { status: 400 } : undefined;
			await app.startChat(ask);

			const end = Date.now() + 90_000;
			let undeclared: string[] = [];
			while (Date.now() < end) {
				undeclared = unexpectedFailures(await app.failuresSeen(), []);
				if (undeclared.length) break;
				await delay(500);
			}
			expect(undeclared, "the chat's error line is recorded").toEqual([
				expect.stringMatching(/^error-message: /),
			]);
			// Declared (below), the same failure does not fail the journey.
			expect(
				unexpectedFailures(await app.failuresSeen(), [/^error-message: /]),
			).toEqual([]);

			// Kept across a reload: the page starts its recorder again.
			await app.reload();
			expect(
				unexpectedFailures(await app.failuresSeen(), []).length,
			).toBeGreaterThan(0);
		},
		{ repos: ["shop-app"], expectedFailures: [/^error-message: /] },
	));
