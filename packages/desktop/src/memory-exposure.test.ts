import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CHANNELS } from "./channels.ts";

/**
 * `ytimesyDesktop.local.memory` (the Memory page's notes of chats on this
 * computer) is reachable only by the app's own origin, through the
 * sender-checked registration. Source lints in the style of
 * chat-files-exposure.test.ts.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const host = read("local", "host.ts");
const ipc = read("local", "memory-ipc.ts");
const main = read("main.ts");
const CALLS = [
	"localMemoryRead",
	"localMemoryEdit",
	"localMemoryHistory",
	"localMemoryUndo",
	"localMemoryClear",
	"localMemorySetEnabled",
] as const;

it("is exposed only inside the preload's exact-origin check", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	for (const call of CALLS)
		expect(
			preload.match(new RegExp(`CHANNELS\\.${call}\\b`, "g"))?.length,
		).toBe(1);
});

it("answers each call only through the module that checks the sender first", () => {
	for (const call of CALLS) {
		expect(ipc.match(new RegExp(`CHANNELS\\.${call}\\b`, "g"))?.length).toBe(1);
		expect(ipc).toMatch(
			new RegExp(
				`CHANNELS\\.${call}, (?:async )?\\(event[^)]*\\) => \\{\\s*fromApp\\(event\\);`,
			),
		);
		expect(host).not.toContain(`CHANNELS.${call}`);
		expect(main).not.toContain(`CHANNELS.${call}`);
	}
	expect(host).toMatch(
		/registerMemoryIpc\(\{\s*ipc: ipcMain,\s*fromApp: input\.fromApp,/,
	);
});

it("has its own channel names", () => {
	const names = Object.values(CHANNELS);
	for (const call of CALLS)
		expect(names.filter((name) => name === CHANNELS[call])).toHaveLength(1);
});

it("the page never names a directory: only a note path, a line or an edit", () => {
	const block = preload.slice(preload.indexOf("memory: {"));
	const call = block.slice(0, block.indexOf("listChatFiles"));
	expect(call).not.toMatch(/directory|cwd|userData/);
});
