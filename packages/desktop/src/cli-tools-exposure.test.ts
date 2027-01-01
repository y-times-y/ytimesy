import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "./channels.ts";
import { registerCliToolsIpc } from "./local/cli-tools/ipc.ts";

/**
 * The CLI manager's calls (`ytimesyDesktop.local.cliTools`) are reachable only
 * by the app's own origin, through the sender-checked registration, and never
 * take a command from the page. Source lints in the style of
 * chat-files-exposure.test.ts, plus the handlers themselves.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const host = read("local", "host.ts");
const ipc = read("local", "cli-tools", "ipc.ts");
const main = read("main.ts");
const update = read("local", "cli-tools", "update.ts");
const detect = read("local", "cli-tools", "detect.ts");

const CALLS = [
	CHANNELS.localCliToolsStatus,
	CHANNELS.localCliToolsRefresh,
	CHANNELS.localCliToolsUpdate,
	CHANNELS.localCliToolsAutoUpdate,
] as const;

it("is exposed only inside the preload's exact-origin check", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(preload.indexOf("cliTools:")).toBeGreaterThan(gate);
	expect(preload.indexOf("cliTools:")).toBeLessThan(expose);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
});

it("registers each call once, through the module that checks the sender first", () => {
	for (const name of ["localCliToolsStatus", "localCliToolsRefresh"])
		expect(ipc).toMatch(
			new RegExp(
				`CHANNELS\\.${name}, \\(event\\) => \\{\\s*fromApp\\(event\\);`,
			),
		);
	expect(ipc).toMatch(
		/CHANNELS\.localCliToolsUpdate, \(event, value\) => \{\s*fromApp\(event\);/,
	);
	expect(ipc).toMatch(
		/CHANNELS\.localCliToolsAutoUpdate, \(event, value\) => \{\s*fromApp\(event\);/,
	);
	expect(host).toMatch(
		/registerCliToolsIpc\(\{\s*ipc: ipcMain,\s*fromApp: input\.fromApp,/,
	);
	for (const channel of CALLS) {
		const name = Object.entries(CHANNELS).find(([, v]) => v === channel)?.[0];
		expect(host).not.toContain(`CHANNELS.${name},`);
		expect(main).not.toContain(`CHANNELS.${name}`);
		expect(Object.values(CHANNELS).filter((v) => v === channel)).toHaveLength(
			1,
		);
	}
});

it("pushes state and progress only to windows showing the app", () => {
	const send = host.slice(host.indexOf("const sendToApp"));
	expect(send.slice(0, send.indexOf("const cliTools"))).toContain(
		"input.isAppUrl(contents.getURL())",
	);
});

it("the page sends only a tool's id: no command, path or arguments", () => {
	const block = preload.slice(preload.indexOf("cliTools:"));
	const call = block.slice(0, block.indexOf("setDefaultPushGuard"));
	expect(call).toContain("update: (id) =>");
	expect(call).not.toMatch(/command|args|file|path|cwd|directory/);
});

it("runs no shell, no sudo and no page text", () => {
	for (const source of [update, detect]) {
		expect(source).not.toMatch(/shell:\s*(true|process\.platform)/);
		expect(source).not.toMatch(/(?<![.\w])exec\(|execSync|spawnSync/);
	}
	expect(update).not.toMatch(/["'`]sudo["'`]/);
});

it("answers nothing for a sender that is not the app's page", async () => {
	const handlers = new Map<string, (event: never, value: unknown) => unknown>();
	const manager = {
		status: vi.fn(async () => ({})),
		refresh: vi.fn(async () => ({})),
		update: vi.fn(async () => ({})),
	};
	const setAutoUpdate = vi.fn();
	registerCliToolsIpc({
		ipc: { handle: (channel, listener) => handlers.set(channel, listener) },
		fromApp: () => {
			throw new Error("Not available on this page.");
		},
		manager: manager as never,
		setAutoUpdate,
	});
	expect([...handlers.keys()].sort()).toEqual([...CALLS].sort());
	for (const channel of CALLS)
		expect(() => handlers.get(channel)?.({} as never, "claude")).toThrow(
			"Not available",
		);
	expect(manager.status).not.toHaveBeenCalled();
	expect(manager.refresh).not.toHaveBeenCalled();
	expect(manager.update).not.toHaveBeenCalled();
	expect(setAutoUpdate).not.toHaveBeenCalled();
});

it("hands the page's value to the manager only after the sender check", async () => {
	const handlers = new Map<string, (event: never, value: unknown) => unknown>();
	const order: string[] = [];
	registerCliToolsIpc({
		ipc: { handle: (channel, listener) => handlers.set(channel, listener) },
		fromApp: () => order.push("check"),
		manager: {
			status: async () => ({}) as never,
			refresh: async () => ({}) as never,
			update: async (id: unknown) => {
				order.push(`update:${String(id)}`);
				return {} as never;
			},
		} as never,
		setAutoUpdate: (on) => order.push(`auto:${on}`),
	});
	await handlers.get(CHANNELS.localCliToolsUpdate)?.({} as never, "codex");
	expect(order).toEqual(["check", "update:codex"]);
	const auto = handlers.get(CHANNELS.localCliToolsAutoUpdate);
	await auto?.({} as never, false);
	expect(order.slice(2)).toEqual(["check", "auto:false"]);
	expect(() => auto?.({} as never, "claude update; x")).toThrow();
	expect(order.slice(4)).toEqual(["check"]);
});
