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
	"deno test",
	"deno test --allow-read",
	"cargo test",
	"bazel build //app:server",
	"bazel test //lib:unit_tests",
	"bazel build //tools:formatter --config=release",
	"go test ./...",
	"(cd web && next build)",
	"vitest run --watch=false",
	"pnpm -w build",
	"pnpm --filter web build",
	"pnpm --filter=web run typecheck",
	"pnpm -r test",
	"pnpm -C packages/app exec tsc --noEmit",
	"npm --prefix web run build",
	"python -m pytest",
	"uv run python3.12 -m pytest -q",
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
	"deno test tests/parser_test.ts",
	"tsc --watch",
	"vitest --watch",
	"webpack serve",
	"pnpm dev",
	"pnpm --filter web dev",
	"pnpm --filter web test src/a.test.ts",
	"python -m http.server",
	"python -m pytest tests/test_a.py",
	"ls build",
	"bazel query //...",
	"bazel buildifier",
	"bazel testing",
])("starts at once: %s", (command) => {
	expect(isHeavyJob(command)).toBe(false);
});

it("gives a machine as many heavy jobs as its memory holds, one at least", () => {
	expect([4096, 8011, 16384].map(heavySlots)).toEqual([1, 2, 4]);
});

it("answers at once however many flags a command has", () => {
	const started = performance.now();
	for (const flag of ["--a ", "-a ", "--filter ", "--filter web "])
		for (const start of ["pnpm ", "npx ", "timeout ", "uv run "])
			expect(isHeavyJob(`${start}${flag.repeat(26)}!`)).toBe(false);
	expect(performance.now() - started).toBeLessThan(200);
});
