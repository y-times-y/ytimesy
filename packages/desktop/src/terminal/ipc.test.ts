import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "../channels.ts";
import { registerTerminalIpc } from "./ipc.ts";
import type { TerminalManager } from "./manager.ts";

const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const APP_SENDER = { id: "app" };
const OTHER_SENDER = { id: "other" };

function setup() {
	const handlers = new Map<string, (event: never, value: unknown) => unknown>();
	const listeners = new Map<string, (event: never, value: unknown) => void>();
	const manager = {
		open: vi.fn(() => ({ replay: "" })),
		write: vi.fn(),
		resize: vi.fn(),
		close: vi.fn(),
		closeAll: vi.fn(),
		count: () => 0,
	} as unknown as TerminalManager & Record<string, ReturnType<typeof vi.fn>>;
	const resolveCwd = vi.fn(async (folder: unknown) => {
		if (folder !== "/picked")
			throw new Error("This computer did not pick that folder.");
		return `/picked/.worktrees/${SESSION}`;
	});
	registerTerminalIpc({
		ipc: {
			handle: (channel, listener) => handlers.set(channel, listener as never),
			on: (channel, listener) => listeners.set(channel, listener as never),
		},
		manager,
		fromApp: (event) => {
			if ((event as { sender: unknown }).sender !== APP_SENDER)
				throw new Error("Not available on this page.");
		},
		resolveCwd,
	});
	const invoke = (channel: string, sender: unknown, value: unknown) =>
		handlers.get(channel)?.({ sender } as never, value);
	const emit = (channel: string, sender: unknown, value: unknown) =>
		listeners.get(channel)?.({ sender } as never, value);
	return { manager, resolveCwd, invoke, emit };
}

it("opens a shell in the chat's worktree for the app's page", async () => {
	const { manager, invoke } = setup();
	await invoke(CHANNELS.terminalOpen, APP_SENDER, {
		folder: "/picked",
		sessionId: SESSION,
		cols: 100,
		rows: 30,
	});
	expect(manager.open).toHaveBeenCalledWith({
		chatId: SESSION,
		cwd: `/picked/.worktrees/${SESSION}`,
		cols: 100,
		rows: 30,
		owner: APP_SENDER,
	});
});

it("refuses to open for any other page, and never works out a folder for it", async () => {
	const { manager, resolveCwd, invoke } = setup();
	await expect(
		invoke(CHANNELS.terminalOpen, OTHER_SENDER, {
			folder: "/picked",
			sessionId: SESSION,
			cols: 80,
			rows: 24,
		}),
	).rejects.toThrow("Not available on this page.");
	expect(resolveCwd).not.toHaveBeenCalled();
	expect(manager.open).not.toHaveBeenCalled();
});

it("refuses a folder this computer did not pick, and a bad chat id or size", async () => {
	const { manager, invoke } = setup();
	const base = { folder: "/picked", sessionId: SESSION, cols: 80, rows: 24 };
	await expect(
		invoke(CHANNELS.terminalOpen, APP_SENDER, { ...base, folder: "/etc" }),
	).rejects.toThrow("did not pick");
	await expect(
		invoke(CHANNELS.terminalOpen, APP_SENDER, { ...base, sessionId: "../x" }),
	).rejects.toThrow("Invalid chat.");
	await expect(
		invoke(CHANNELS.terminalOpen, APP_SENDER, { ...base, cols: "80" }),
	).rejects.toThrow("Invalid size.");
	expect(manager.open).not.toHaveBeenCalled();
});

it("passes input, resize and close through for the app's page only", () => {
	const { manager, emit } = setup();
	emit(CHANNELS.terminalWrite, APP_SENDER, {
		sessionId: SESSION,
		data: "pwd\r",
	});
	emit(CHANNELS.terminalResize, APP_SENDER, {
		sessionId: SESSION,
		cols: 90,
		rows: 20,
	});
	emit(CHANNELS.terminalClose, APP_SENDER, { sessionId: SESSION });
	expect(manager.write).toHaveBeenCalledWith(SESSION, "pwd\r");
	expect(manager.resize).toHaveBeenCalledWith(SESSION, 90, 20);
	expect(manager.close).toHaveBeenCalledWith(SESSION);
});

it("ignores input, resize and close from any other page, without throwing", () => {
	const { manager, emit } = setup();
	for (const [channel, value] of [
		[CHANNELS.terminalWrite, { sessionId: SESSION, data: "rm -rf ~\r" }],
		[CHANNELS.terminalResize, { sessionId: SESSION, cols: 90, rows: 20 }],
		[CHANNELS.terminalClose, { sessionId: SESSION }],
	] as const)
		expect(() => emit(channel, OTHER_SENDER, value)).not.toThrow();
	expect(manager.write).not.toHaveBeenCalled();
	expect(manager.resize).not.toHaveBeenCalled();
	expect(manager.close).not.toHaveBeenCalled();
});

it("ignores malformed calls from the app's own page", () => {
	const { manager, emit } = setup();
	emit(CHANNELS.terminalWrite, APP_SENDER, { sessionId: SESSION, data: 5 });
	emit(CHANNELS.terminalWrite, APP_SENDER, { sessionId: "nope", data: "x" });
	emit(CHANNELS.terminalWrite, APP_SENDER, {
		sessionId: SESSION,
		data: "x".repeat(1_000_001),
	});
	emit(CHANNELS.terminalResize, APP_SENDER, {
		sessionId: SESSION,
		cols: "a",
		rows: 1,
	});
	emit(CHANNELS.terminalWrite, APP_SENDER, null);
	expect(manager.write).not.toHaveBeenCalled();
	expect(manager.resize).not.toHaveBeenCalled();
});

// ---- source lints, in the style of window-security-lint.test.ts -------------

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const code = (text: string) =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const preload = read("preload.ts");
const main = code(read("main.ts"));
const ipcSource = code(read("terminal", "ipc.ts"));

it("exposes `terminal` on the bridge only inside the exact-origin check", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const terminal = preload.indexOf("const terminal:");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(terminal).toBeGreaterThan(gate);
	expect(expose).toBeGreaterThan(terminal);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	expect(preload).toMatch(/\bterminal,/);
	for (const name of [
		"terminalOpen",
		"terminalWrite",
		"terminalResize",
		"terminalClose",
		"terminalEvent",
	])
		expect(preload).toContain(`CHANNELS.${name}`);
});

it("checks the sender in every terminal channel, and registers none elsewhere", () => {
	expect(ipcSource).toMatch(
		/ipc\.handle\(CHANNELS\.terminalOpen, async \(event, value\) => \{\s*fromApp\(event\);/,
	);
	expect(ipcSource.match(/ipc\.handle\(/g)?.length).toBe(1);
	// Every fire-and-forget call goes through send(), which calls fromApp first.
	expect(ipcSource).toMatch(
		/ipc\.on\(channel, \(event, value\) => \{\s*try \{\s*fromApp\(event\);/,
	);
	expect(ipcSource.match(/ipc\.on\(/g)?.length).toBe(1);
	for (const name of [
		"terminalOpen",
		"terminalWrite",
		"terminalResize",
		"terminalClose",
	]) {
		expect(main).not.toContain(`CHANNELS.${name}`);
		expect(read("local", "host.ts")).not.toContain(`CHANNELS.${name}`);
	}
	// The terminal's output goes to the window that opened it, never broadcast.
	expect(main).not.toMatch(/getAllWindows\(\)[\s\S]{0,200}terminalEvent/);
});

it("reads no development variable, and never persists or uploads terminal output", () => {
	for (const file of ["manager.ts", "shell.ts", "pty.ts", "ipc.ts"]) {
		const text = code(read("terminal", file));
		expect(text, file).not.toMatch(/YTIMESY_DEV_/);
		// Output stays in memory: no files written, no network.
		expect(text, file).not.toMatch(/writeFile|appendFile|createWriteStream/);
		expect(text, file).not.toMatch(
			/fetch\(|https?\.request|net\.request|WebSocket/,
		);
	}
});

it("closes every shell when the app quits", () => {
	expect(main).toMatch(/terminals\??\.closeAll\(\)/);
});

it("keeps node-pty out of the bundle and out of the asar, and sets the helper's bit", () => {
	const build = read("..", "build.mjs");
	expect(build).toMatch(/external:\s*\["electron",\s*"node-pty"\]/);
	const builder = read("..", "electron-builder.yml");
	expect(builder).toMatch(
		/asarUnpack:\s*\n\s*-\s*"?node_modules\/node-pty\/\*\*/,
	);
	expect(builder).toMatch(/npmRebuild:\s*false/);
	expect(builder).toMatch(/afterPack:\s*after-pack\.cjs/);
	expect(read("..", "after-pack.cjs")).toContain("spawn-helper");
});
