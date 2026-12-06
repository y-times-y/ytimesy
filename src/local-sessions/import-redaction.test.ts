import { describe, expect, it } from "vitest";
import { redactForImport } from "./import-items.ts";

const sha = "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3";
const digest =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("redaction keeps identifiers and masks secrets", () => {
	it("keeps git SHAs and sha256 digests, in prose and in git output", () => {
		expect(redactForImport(`fixed in commit ${sha}`)).toBe(
			`fixed in commit ${sha}`,
		);
		const git = redactForImport(
			`sha256: ${digest}\ndiff --git a/x b/x\nindex ${sha}..${sha}`,
		);
		expect(git).toContain(digest);
		expect(git).toContain(`index ${sha}..${sha}`);
	});

	it("still masks API keys, including one made of a 40-char hex", () => {
		expect(redactForImport(`use sk-live-${sha} now`)).not.toContain(sha);
		expect(redactForImport(`key_${sha}`)).not.toContain(sha);
		expect(
			redactForImport("Authorization: Bearer abcdefghijklmnop1234"),
		).not.toContain("abcdefghijklmnop1234");
		expect(redactForImport("x".repeat(50))).toBe("[redacted]");
	});

	it("masks a long hex that is not a whole 40 or 64 word", () => {
		expect(redactForImport(`token ${"ab12".repeat(15)}`)).not.toContain(
			"ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12",
		);
	});
});
