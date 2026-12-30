import { defineConfig } from "vitest/config";
import { BalancedSequencer } from "./scripts/vitest-shards";

export default defineConfig({
	test: {
		include: [
			"tests/**/*.test.{ts,tsx}",
			"scripts/loadtest/**/*.test.ts",
			"scripts/ademark/**/*.test.ts",
			"src/**/*.test.{ts,tsx}",
			"packages/*/src/**/*.test.ts",
			"infra/fake-model/**/*.test.ts",
		],
		environment: "node",
		// Only a hang should reach these. The defaults (5 and 10 seconds) also
		// caught slow moments of a busy CI machine: setting up a test database
		// or compiling a large module takes that long there.
		testTimeout: 30_000,
		hookTimeout: 60_000,
		// CI shards by time, not by file count (scripts/vitest-shards.ts).
		sequence: { sequencer: BalancedSequencer },
	},
});
