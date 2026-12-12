// The desktop app's end-to-end journeys (packages/desktop/e2e, docs/releases.md):
//   pnpm e2e:desktop
// One app at a time against one local stack, so the files run one after another.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("../../..", import.meta.url));

export default defineConfig({
	root,
	test: {
		include: ["packages/desktop/e2e/journeys/*.e2e.ts"],
		globalSetup: ["packages/desktop/e2e/global-setup.ts"],
		environment: "node",
		fileParallelism: false,
		maxWorkers: 1,
		testTimeout: 240_000,
		hookTimeout: 300_000,
		// A journey is never retried: a flaky journey is a bug of the journey or of the app.
		retry: 0,
		// Every journey by name, with what it logged (an expected failure says which bug).
		reporters: ["verbose"],
		silent: false,
	},
});
