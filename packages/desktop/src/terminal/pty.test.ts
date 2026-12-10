import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createTerminalManager } from "./manager.ts";
import {
	makeSpawnHelperExecutable,
	nodePtySpawn,
	windowsPtyOptions,
} from "./pty.ts";
import { terminalShell } from "./shell.ts";

it("sets the spawn helper's executable bit in every prebuild folder", () => {
	if (process.platform === "win32") return;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pty-helper-"));
	const helper = path.join(root, "prebuilds", "darwin-arm64", "spawn-helper");
	fs.mkdirSync(path.dirname(helper), { recursive: true });
	fs.writeFileSync(helper, "x", { mode: 0o644 });
	makeSpawnHelperExecutable(root, "darwin");
	expect(fs.statSync(helper).mode & 0o111).not.toBe(0);
	// Windows has no such file and no bit.
	fs.chmodSync(helper, 0o644);
	makeSpawnHelperExecutable(root, "win32");
	expect(fs.statSync(helper).mode & 0o111).toBe(0);
});

it("uses the bundled conpty on Windows, whose close never forks", () => {
	expect(windowsPtyOptions("win32")).toEqual({ useConptyDll: true });
	expect(windowsPtyOptions("linux")).toEqual({});
	expect(windowsPtyOptions("darwin")).toEqual({});
});

// The real node-pty, where it has a binary for this computer.
const spawn = process.platform === "win32" ? null : nodePtySpawn();

it.skipIf(!spawn)(
	"runs a real shell in the chat's folder and echoes what it is told",
	async () => {
		const folder = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "pty-real-")),
		);
		let output = "";
		const manager = createTerminalManager({
			spawn: spawn as NonNullable<typeof spawn>,
			shell: () => terminalShell(process.platform, process.env),
			push: (_owner, event) => {
				if (event.kind === "data") output += event.data;
			},
		});
		manager.open({ chatId: "c", cwd: folder, cols: 80, rows: 24, owner: {} });
		manager.write("c", "pwd\r");
		const deadline = Date.now() + 10_000;
		while (!output.includes(folder) && Date.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 50));
		manager.closeAll();
		expect(output).toContain(folder);
		expect(manager.count()).toBe(0);
	},
	15_000,
);
