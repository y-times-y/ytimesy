import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: [
			"tests/**/*.test.{ts,tsx}",
			"scripts/loadtest/**/*.test.ts",
			"scripts/ademark/**/*.test.ts",
			"src/**/*.test.{ts,tsx}",
			"packages/*/src/**/*.test.ts",
			"packages/desktop/e2e/*.test.ts",
			"infra/fake-model/**/*.test.ts",
		],
		environment: "node",
	},
});
