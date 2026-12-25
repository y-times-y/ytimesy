import { expect, it } from "vitest";
import { heavySlots, isHeavyJob } from "./heavy-jobs";

it.each([
	"tsc",
	"npx tsc --noEmit -p .",
	"cd packages/app && pnpm run build",
	"pnpm typecheck",
	"pnpm test:typecheck; pnpm test",
	"CI=1 NODE_OPTIONS='--max-old-space-size=4096' pnpm exec vitest run",
	"timeout 600 pnpm test 2>&1 | tail -20",
	"pytest -q",
	"cargo test",
	"go test ./...",
	"(cd web && next build)",
	"vitest run --watch=false",
])("waits its turn: %s", (command) => {
	expect(isHeavyJob(command)).toBe(true);
});

it.each([
	"git status --short",
	"rg 'pnpm build' docs",
	"cat scripts/build.ts",
	"git commit -m 'fix build'",
	"pnpm test src/a.test.ts",
	"npx vitest run packages/math",
	"pytest tests/test_a.py",
	"tsc --watch",
	"vitest --watch",
	"webpack serve",
	"pnpm dev",
	"ls build",
])("starts at once: %s", (command) => {
	expect(isHeavyJob(command)).toBe(false);
});

it("gives a machine as many heavy jobs as its memory holds, one at least", () => {
	expect([4096, 8011, 16384].map(heavySlots)).toEqual([1, 2, 4]);
});
