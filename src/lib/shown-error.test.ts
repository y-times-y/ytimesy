import { expect, it } from "vitest";
import { z } from "zod";
import { CONNECTION_LOST, SOMETHING_FAILED, shownError } from "./shown-error";

const plain = "Something went wrong on our side. Try again in a moment.";

it("never shows a validation error as the code wrote it", () => {
	const result = z
		.object({ projectId: z.uuid() })
		.safeParse({ projectId: "local-9fb17bc19d8b32a9" });
	expect(result.error?.message).toContain("Invalid UUID");
	expect(shownError(result.error)).toBe(plain);
	expect(shownError(new Error(JSON.stringify(result.error?.issues)))).toBe(
		plain,
	);
});

it("never shows the database's words for an id it cannot read", () => {
	expect(
		shownError(
			new Error('invalid input syntax for type uuid: "local-9fb17bc19d8b32a9"'),
		),
	).toBe(plain);
});

it("keeps a reason written for people, without the app bridge's prefix", () => {
	expect(shownError(new Error("Project is not available."))).toBe(
		"Project is not available.",
	);
	expect(
		shownError(
			new Error(
				"Error invoking remote method 'local:x': Error: This computer did not pick that folder.",
			),
		),
	).toBe("This computer did not pick that folder.");
});

it("says a lost connection, and something for an error without words", () => {
	expect(shownError(new TypeError("Failed to fetch"))).toBe(CONNECTION_LOST);
	expect(shownError(new Error(""))).toBe(SOMETHING_FAILED);
	expect(shownError(new Response("x"), "Could not load secrets.")).toBe(
		"Could not load secrets.",
	);
	expect(shownError(null)).toBeUndefined();
});
