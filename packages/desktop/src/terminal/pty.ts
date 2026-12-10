/**
 * The real pty: node-pty (Microsoft's, the one VS Code's terminal uses),
 * loaded when the first terminal opens, never at start. It is a native
 * module, so it stays out of the esbuild bundle (build.mjs) and out of the
 * asar (electron-builder.yml asarUnpack). Version 1.1 uses N-API, so one
 * build runs in any Electron; it ships ready-made binaries for macOS (arm64,
 * x64) and Windows (arm64, x64), and is compiled at install on Linux.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { PtyProcess, SpawnPty } from "./manager.ts";

type NodePty = {
	spawn(
		file: string,
		args: string[],
		options: {
			name: string;
			cwd: string;
			env: Record<string, string>;
			cols: number;
			rows: number;
			useConptyDll?: boolean;
		},
	): {
		onData(listener: (chunk: string) => void): unknown;
		onExit(listener: (event: { exitCode: number }) => void): unknown;
		write(chunk: string): void;
		resize(cols: number, rows: number): void;
		kill(): void;
	};
};

/**
 * npm's package has the macOS spawn-helper without its executable bit (the
 * build hook after-pack.cjs fixes an installer; this fixes a development run
 * and an install that lost it). Without it every spawn fails with posix_spawnp.
 */
export function makeSpawnHelperExecutable(
	root: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (platform === "win32") return;
	const folders = [path.join(root, "prebuilds"), path.join(root, "build")];
	for (const folder of folders) {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(folder, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const helper = path.join(folder, entry.name, "spawn-helper");
			try {
				if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
			} catch {
				// A read-only install: the installer already set the bit.
			}
		}
	}
}

/**
 * node-pty's own conpty on Windows forks a helper to list the console's
 * processes when a terminal closes, and `child_process.fork` is refused in this
 * app (the runAsNode fuse is off): an unhandled rejection, and the shell's
 * process tree is left running. The bundled conpty.dll path does not fork.
 */
export function windowsPtyOptions(
	platform: NodeJS.Platform = process.platform,
) {
	return platform === "win32" ? { useConptyDll: true } : {};
}

let loaded: NodePty | null | undefined;

function load(): NodePty | null {
	if (loaded !== undefined) return loaded;
	try {
		// A plain require: esbuild leaves it (node-pty is external) and Node
		// finds it in node_modules, or in app.asar.unpacked once packaged.
		const require = createRequire(__filename);
		const root = path.dirname(require.resolve("node-pty/package.json"));
		makeSpawnHelperExecutable(root.replace("app.asar", "app.asar.unpacked"));
		loaded = require("node-pty") as NodePty;
	} catch {
		loaded = null;
	}
	return loaded;
}

/** The real spawn, or null when node-pty has no binary for this computer. */
export function nodePtySpawn(): SpawnPty | null {
	const pty = load();
	if (!pty) return null;
	return (file, args, options): PtyProcess => {
		const child = pty.spawn(file, args, {
			name: "xterm-256color",
			...options,
			...windowsPtyOptions(),
		});
		return {
			onData: (listener) => void child.onData(listener),
			onExit: (listener) =>
				void child.onExit((event) => listener(event.exitCode)),
			write: (chunk) => child.write(chunk),
			resize: (cols, rows) => {
				try {
					child.resize(cols, rows);
				} catch {
					// The shell already exited.
				}
			},
			kill: () => {
				try {
					child.kill();
				} catch {
					// Already gone.
				}
			},
		};
	};
}
