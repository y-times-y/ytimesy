import { parsePatch } from "diff";
import { expect, it } from "vitest";
import { redactShortened, shortenPatch } from "./diff-shorten";

const patch = (lines: string[]) =>
	`diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -10,${lines.filter((l) => l[0] !== "+").length} +10,${lines.filter((l) => l[0] !== "-").length} @@ fn()\n${lines.join("\n")}\n`;

it("leaves an ordinary patch exactly as it is", () => {
	const text = patch([" a", "-b", "+c"]);
	expect(shortenPatch(text, 10_000)).toBe(text);
});

it("cuts to a valid patch: whole lines, and a header that counts them", () => {
	const text = patch(
		Array.from({ length: 200 }, (_, i) => (i % 2 ? `+new ${i}` : `-old ${i}`)),
	);
	const short = shortenPatch(text, 600);
	expect(short.length).toBeLessThanOrEqual(600);
	const hunk = parsePatch(short)[0]?.hunks[0];
	expect(hunk?.oldStart).toBe(10);
	expect(hunk?.lines.length).toBeGreaterThan(10);
	expect((hunk?.oldLines ?? 0) + (hunk?.newLines ?? 0)).toBe(
		hunk?.lines.length,
	);
});

it("a removed line that starts with dashes is not read as a header", () => {
	const short = shortenPatch(patch([`--- ${"x".repeat(900)}`, "+ok"]), 10_000);
	expect(short).toMatch(/^--- x+… \(403 more characters\)$/m);
	expect(() => parsePatch(short)).not.toThrow();
});

it("never cuts an emoji in half", () => {
	const short = shortenPatch(
		patch([`+${"x".repeat(499)}😀${"y".repeat(50)}`]),
		10_000,
	);
	expect(short).toMatch(/^\+x{499}… \(52 more characters\)$/m);
});

it("a secret that the cut went through leaves none of its start behind", () => {
	const secret = "sk-live-0123456789abcdef";
	const short = shortenPatch(
		patch([`+${"x".repeat(490)}${secret}${"y".repeat(100)}`]),
		10_000,
	);
	expect(short).toContain("sk-live-01");
	const safe = redactShortened(short, secret);
	expect(safe).not.toContain("sk-live");
	expect(safe).toContain("[REDACTED]… (");
	expect(redactShortened(`+a ${secret} b`, secret)).toBe("+a [REDACTED] b");
});
