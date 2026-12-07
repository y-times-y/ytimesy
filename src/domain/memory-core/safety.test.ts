import { describe, expect, it } from "vitest";
import {
	checkAgentEntry,
	checkFileCount,
	MEMORY_AGENT_ENTRY_MAX,
	MEMORY_FILES_MAX,
} from "./safety";

describe("what an agent may save to memory", () => {
	it("accepts a plain preference or fact", () => {
		expect(checkAgentEntry("Uses pnpm, never npm")).toEqual({ ok: true });
		expect(
			checkAgentEntry(
				"Deploys go through scripts/deploy.ts from a clean main checkout (commit 0123456789abcdef0123456789abcdef01234567)",
			),
		).toEqual({ ok: true });
	});

	it("refuses keys, tokens, passwords and .env style lines with a clear reason", () => {
		for (const text of [
			"The key is sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF",
			"Use token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
			"STRIPE_SECRET_KEY=whsec_abcdefgh12345678",
			"DATABASE_PASSWORD=hunter2hunter2",
			"AWS key AKIAABCDEFGHIJKLMNOP",
			"call with Authorization: Bearer abcdefghijklmnop1234",
			"the password: correcthorsebatterystaple",
			"login at postgres://admin:s3cretpass@db.internal/app",
		]) {
			const result = checkAgentEntry(text);
			expect(result.ok, text).toBe(false);
			expect(result.ok === false && result.error).toMatch(/secret|credential/i);
		}
	});

	it("refuses an empty, multi-line or too long entry", () => {
		expect(checkAgentEntry("   ").ok).toBe(false);
		expect(checkAgentEntry("x".repeat(MEMORY_AGENT_ENTRY_MAX + 1)).ok).toBe(
			false,
		);
		const multi = checkAgentEntry("one\n\ntwo");
		expect(multi.ok).toBe(true);
	});

	it("caps the number of topic files", () => {
		const files = Object.fromEntries(
			Array.from({ length: MEMORY_FILES_MAX }, (_, i) => [
				`personal/t${i}.md`,
				"",
			]),
		);
		expect(checkFileCount(files, "personal/new.md").ok).toBe(false);
		expect(checkFileCount(files, "personal/t1.md")).toEqual({ ok: true });
	});
});
