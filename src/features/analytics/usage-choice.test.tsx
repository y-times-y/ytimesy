import { expect, it } from "vitest";
import { USAGE_CHOICE_DETAILS } from "./usage-choice";

it("keeps the memory snapshot caveat and retention in its details", () => {
	// Not a promise a crash dump cannot keep: it is a memory snapshot.
	expect(USAGE_CHOICE_DETAILS).toContain("memory snapshot");
	expect(USAGE_CHOICE_DETAILS).toContain("chat text");
	expect(USAGE_CHOICE_DETAILS).toContain("30 days");
	expect(USAGE_CHOICE_DETAILS).not.toContain("Never your code");
});
