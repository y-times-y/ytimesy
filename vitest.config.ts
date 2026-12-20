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
		// CI shards by time, not by file count (scripts/vitest-shards.ts).
		sequence: { sequencer: BalancedSequencer },
	},
});
