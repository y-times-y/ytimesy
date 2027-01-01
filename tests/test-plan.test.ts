import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { alwaysRuns, needsEveryTest } from "../scripts/test-plan";

describe("which tests a pull request runs (scripts/test-plan.ts)", () => {
	test("an ordinary change runs the tests it affects", () => {
		expect(
			needsEveryTest([
				"src/features/sessions/model-picker-format.ts",
				"src/domain/machine-size.ts",
				"packages/mobile/src/app/index.tsx",
				"docs/releases.md",
			]),
		).toBeNull();
	});
	for (const file of [
		"supabase/migrations/20261231200000_work_started_at.sql",
		"src/domain/desktop-sign-in.ts",
		"src/components/auth/sign-in.tsx",
		"src/domain/sealed-box.ts",
		"src/server/adapters/api-turns.ts",
		"src/server/adapters/freestyle/delete-vm.ts",
		"src/server/adapters/github/git-proxy.ts",
		"packages/desktop/src/local/store-chats/store.ts",
		"package.json",
		"pnpm-lock.yaml",
		"vitest.config.ts",
		".github/workflows/ci.yml",
		"scripts/test-plan.ts",
	])
		test(`${file} runs every test`, () => {
			expect(needsEveryTest(["docs/releases.md", file])).toBe(file);
		});
	test("a test of the sign-in alone does not", () => {
		expect(needsEveryTest(["src/domain/desktop-sign-in.test.ts"])).toBeNull();
	});
	test("a quick test that reads or runs files always runs: no import says what it covers", () => {
		const quick = "tests/quick.test.ts";
		expect(alwaysRuns(quick, 'readFileSync("docs/a.md")')).toBe(true);
		expect(alwaysRuns(quick, 'spawnSync("bash", ["scripts/a.sh"])')).toBe(true);
		expect(alwaysRuns(quick, 'import { a } from "./a"')).toBe(false);
	});
	test("a slow one runs when its imports are reached, or when it has none", () => {
		const slow = "tests/origin-update-script.test.ts";
		const reads = 'readFileSync("scripts/a.sh")';
		expect(alwaysRuns(slow, `import { a } from "#/a";\n${reads}`)).toBe(false);
		expect(alwaysRuns(slow, reads)).toBe(true);
		// These read the migrations, and a migration runs every test.
		expect(
			alwaysRuns("src/server/adapters/device-move.sql.test.ts", reads),
		).toBe(false);
	});
});

describe("ci.yml", () => {
	const ci = readFileSync(".github/workflows/ci.yml", "utf8");
	test("splits into as many shards as it starts", () => {
		const shards = ci.match(/shard: \[([\d, ]+)\]/)?.[1]?.split(",").length;
		expect(ci).toContain(`--shard=\${{ matrix.shard }}/${shards}`);
	});
	test("records the tested files only after the verdict", () => {
		const verdict = ci.indexOf("scripts/test-ratchet.ts vitest.json");
		expect(verdict).toBeGreaterThan(0);
		expect(ci.indexOf("name: tested-tree-")).toBeGreaterThan(verdict);
	});
});
