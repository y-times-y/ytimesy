// The desktop app's end-to-end journeys (packages/desktop/e2e, docs/releases.md):
//   pnpm e2e:desktop
// One app at a time against one local stack, so the files run one after another.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BalancedSequencer } from "../../../scripts/vitest-shards";
import { journeySetPattern } from "./journey-set";

const root = fileURLToPath(new URL("../../..", import.meta.url));

export default defineConfig({
	root,
	test: {
		include: ["packages/desktop/e2e/journeys/*.e2e.ts"],
		globalSetup: ["packages/desktop/e2e/global-setup.ts"],
		// E2E_SET=linux|mac|all picks the journeys by the @mac tag (journey-set.ts).
		testNamePattern: journeySetPattern(process.env.E2E_SET),
		// E2E_SET=mac finds nothing until a journey is tagged @mac: that is a pass.
		passWithNoTests: true,
		environment: "node",
		fileParallelism: false,
		maxWorkers: 1,
		// Shards by time (tests/slow-files.json).
		sequence: { sequencer: BalancedSequencer },
		testTimeout: 240_000,
		hookTimeout: 300_000,
		// A journey is never retried: a flaky journey is a bug of the journey or of the app.
		retry: 0,
		// Every journey by name, with what it logged (an expected failure says which bug).
		reporters: ["verbose"],
		silent: false,
	},
});
