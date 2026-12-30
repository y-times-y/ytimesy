// Bundles the main process, the preload script and the local worker, with the
// CLI's import and the app's local-session readers, into dist/. esbuild comes
// from the repository's root node_modules (like packages/ytimesy-cli).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { importMetaUrlShim, quickjsWasmDefine } from "./build-options.mjs";

// fileURLToPath: a URL's pathname is "/C:/…" on Windows.
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const { version } = JSON.parse(readFileSync(here("./package.json"), "utf8"));
// The commit this build comes from (short): CI's, else the checkout's. About,
// Settings and diagnostics name it (src/version-info.ts).
const commit = (() => {
	try {
		const full =
			process.env.GITHUB_SHA ||
			execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: here("../.."),
				encoding: "utf8",
			}).trim();
		return full.slice(0, 7);
	} catch {
		return "dev";
	}
})();

const common = {
	bundle: true,
	platform: "node",
	format: "cjs",
	target: "node22",
	minify: false,
	sourcemap: "linked",
	legalComments: "none",
	logLevel: "warning",
	// The app's sources use the repository's "#/" paths.
	tsconfig: here("../../tsconfig.json"),
	// The CLI's version constant: the desktop reports its own.
	define: {
		__YTIMESY_VERSION__: JSON.stringify(`desktop-${version}`),
		__YTIMESY_COMMIT__: JSON.stringify(commit),
	},
};
// The bundles that run in Node (all but the sandboxed preload, which cannot
// require node:url): import.meta.url is each bundle's own file.
const node = {
	...common,
	banner: importMetaUrlShim.banner,
	define: { ...common.define, ...importMetaUrlShim.define },
};

await Promise.all([
	build({
		...node,
		entryPoints: [here("./src/main.ts")],
		outfile: here("./dist/main.cjs"),
		// node-pty is native: loaded from node_modules (app.asar.unpacked once packaged).
		external: ["electron", "node-pty"],
	}),
	build({
		...common,
		entryPoints: [here("./src/preload.ts")],
		outfile: here("./dist/preload.cjs"),
		external: ["electron"],
		// A sandboxed preload cannot load source maps from disk.
		sourcemap: false,
	}),
	build({
		...common,
		entryPoints: [here("./src/computer/guide-preload.ts")],
		outfile: here("./dist/guide-preload.cjs"),
		external: ["electron"],
		sourcemap: false,
	}),
	build({
		...node,
		entryPoints: [here("./src/local/worker.ts")],
		outfile: here("./dist/local-worker.cjs"),
	}),
	// "Continue a session": one agent's store read off the main process.
	build({
		...node,
		entryPoints: [here("./src/local/agent-sessions-worker.ts")],
		outfile: here("./dist/agent-sessions-worker.cjs"),
		sourcemap: false,
	}),
	// A full-access plugin's own process (plugins/plugin-worker.ts).
	build({
		...node,
		entryPoints: [here("./src/plugins/plugin-worker.ts")],
		outfile: here("./dist/plugin-worker.cjs"),
		sourcemap: false,
	}),
	// Local chats' runner: ytimesy's harness on this computer (large).
	build({
		...node,
		// run_code's QuickJS WebAssembly (src/local/code-mode-wasm.ts).
		define: { ...node.define, ...quickjsWasmDefine() },
		entryPoints: [here("./src/local/runner-worker.ts")],
		outfile: here("./dist/local-runner.cjs"),
		sourcemap: false,
	}),
]);
copyFileSync(here("./src/offline.html"), here("./dist/offline.html"));
copyFileSync(here("./src/sign-in-wait.html"), here("./dist/sign-in-wait.html"));
copyFileSync(here("./src/loading.html"), here("./dist/loading.html"));
copyFileSync(
	here("./src/computer/permission-guide.html"),
	here("./dist/permission-guide.html"),
);
// The app icon, from the brand's opaque 512 px mark (public/brand/README.md).
mkdirSync(here("./.build"), { recursive: true });
copyFileSync(
	here("../../public/brand/github-avatar.png"),
	here("./.build/icon.png"),
);
// The tray and menu bar icon (scaled down by the app).
copyFileSync(
	here("../../public/brand/github-avatar.png"),
	here("./dist/tray.png"),
);
