// The real-model release smoke (scripts/desktop-release-smoke.ts runs it; never CI).
// The same stack and paired profile as the journeys (global-setup.ts), one session.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

export default defineConfig({
	root,
	test: {
		include: ["packages/desktop/e2e/release-smoke/*.smoke.ts"],
		globalSetup: ["packages/desktop/e2e/global-setup.ts"],
		environment: "node",
		fileParallelism: false,
		maxWorkers: 1,
		testTimeout: 40 * 60_000,
		hookTimeout: 300_000,
		retry: 0,
		reporters: ["verbose"],
		silent: false,
	},
});
