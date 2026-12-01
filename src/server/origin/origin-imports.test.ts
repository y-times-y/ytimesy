import { build } from "esbuild";
import { expect, it } from "vitest";

/**
 * The origin runs on plain Node: nothing it imports may reach
 * `cloudflare:workers` (only the Durable Object classes do) or the executor
 * module that holds them.
 */
it("the origin entry reaches no Cloudflare-only module", async () => {
	const result = await build({
		entryPoints: ["src/server/origin/main.ts"],
		bundle: true,
		write: false,
		metafile: true,
		platform: "node",
		format: "esm",
		packages: "external",
		logLevel: "silent",
		tsconfig: "tsconfig.json",
		external: ["cloudflare:*"],
	});
	const inputs = Object.keys(result.metafile.inputs);
	const imports = Object.values(result.metafile.inputs).flatMap((input) =>
		input.imports.map((entry) => entry.path),
	);
	expect(
		imports.filter((path) => path.startsWith("cloudflare:workers")),
	).toEqual([]);
	for (const forbidden of [
		"src/server/edge/executor.ts",
		"src/server/edge/background-jobs.ts",
		"src/server/edge/user-hub.ts",
		"src/server/edge/y-squared-crew.ts",
		"src/server/edge/project-environment.ts",
		"src/server/edge/turn-box-worker.ts",
	])
		expect(inputs).not.toContain(forbidden);
	expect(inputs).toContain("src/server/edge/turn-box-host.ts");
}, 60_000);
