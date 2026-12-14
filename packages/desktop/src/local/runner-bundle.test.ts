import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, describe, expect, test } from "vitest";
import { importMetaUrlShim, quickjsWasmDefine } from "../../build-options.mjs";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Outside the repository: the bundle finds no node_modules, as when packaged.
const out = mkdtempSync(join(tmpdir(), "ytimesy-runner-bundle-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

/** The runner bundle's options (build.mjs), for another entry. */
const runnerOptions = () =>
	({
		bundle: true,
		platform: "node",
		format: "cjs",
		target: "node22",
		logLevel: "silent",
		tsconfig: here("../../../../tsconfig.json"),
		banner: importMetaUrlShim.banner,
		define: { ...importMetaUrlShim.define, ...quickjsWasmDefine() },
	}) as const;

describe("the desktop's runner bundle", () => {
	// The owner's report: in a chat on This computer, run_code calling
	// tools.agent twice in a Promise.all failed with "The argument 'filename'
	// must be a file URL object, file URL string, or absolute path string.
	// Received undefined": QuickJS called createRequire(import.meta.url),
	// which a CommonJS bundle leaves undefined.
	test("run_code starts QuickJS and runs a program that calls tools.agent twice at once", async () => {
		const probe = join(out, "probe.ts");
		writeFileSync(
			probe,
			`import { provideBundledCodeModeWasm } from ${JSON.stringify(here("./code-mode-wasm.ts"))};
import { runSandboxedProgram } from ${JSON.stringify(here("../../../../src/server/services/code-mode-sandbox.ts"))};
provideBundledCodeModeWasm();
runSandboxedProgram({
	code: "return await Promise.all(['Read A', 'Read B'].map(title => tools.agent({ role: 'researcher', title, brief: 'b' })))",
	tools: ["agent"],
	call: async (name, args) => ({ started: args.title }),
	signal: new AbortController().signal,
}).then(
	(outcome) => console.log(JSON.stringify(outcome)),
	(error) => console.log(JSON.stringify({ threw: String(error && error.message) })),
);`,
		);
		const bundle = join(out, "probe.cjs");
		await build({ ...runnerOptions(), entryPoints: [probe], outfile: bundle });
		const printed = execFileSync(process.execPath, [bundle], {
			cwd: out,
			encoding: "utf8",
		});
		const outcome = JSON.parse(printed.trim().split("\n").at(-1) ?? "{}");
		expect(outcome.threw).toBeUndefined();
		expect(outcome.ok).toBe(true);
		expect(JSON.parse(outcome.result)).toEqual([
			{ started: "Read A" },
			{ started: "Read B" },
		]);
	}, 60_000);

	// import.meta.env (effect reads it optionally) may stay empty; a file URL may not.
	test("leaves no dependency reading an empty import.meta.url, filename or dirname", async () => {
		const result = await build({
			...runnerOptions(),
			entryPoints: [here("./runner-worker.ts")],
			outfile: join(out, "local-runner.cjs"),
			write: false,
		});
		const text = result.outputFiles[0]?.text ?? "";
		expect(text).toContain("__ytimesyImportMetaUrl");
		expect(
			text.match(/import_meta\d*\??\.(url|filename|dirname)\b/g) ?? [],
		).toEqual([]);
	}, 120_000);
});
