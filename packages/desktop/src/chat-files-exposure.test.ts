import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CHANNELS } from "./channels.ts";

/**
 * `ytimesyDesktop.local.writeChatFile` (the Files tab's save) is reachable only
 * by the app's own origin, through the sender-checked registration. Source
 * lints in the style of chats-exposure.test.ts.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const host = read("local", "host.ts");
const ipc = read("local", "chat-files-ipc.ts");
const main = read("main.ts");

it("is exposed only inside the preload's exact-origin check", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	expect(preload).toContain("writeChatFile:");
	expect(preload.match(/CHANNELS\.localWriteChatFile/g)?.length).toBe(1);
});

it("is answered only through the module that checks the sender first", () => {
	// The one registration, with the sender check as the handler's first call.
	expect(ipc.match(/CHANNELS\.localWriteChatFile/g)?.length).toBe(1);
	expect(ipc).toMatch(
		/CHANNELS\.localWriteChatFile, \(event, value\) => \{\s*fromApp\(event\);/,
	);
	// host.ts passes it the app-origin check and registers it nowhere else.
	expect(host).toMatch(
		/registerChatFilesIpc\(\{\s*ipc: ipcMain,\s*fromApp: input\.fromApp,/,
	);
	expect(host).not.toContain("CHANNELS.localWriteChatFile");
	expect(main).not.toContain("CHANNELS.localWriteChatFile");
});

it("has its own channel name", () => {
	const names = Object.values(CHANNELS);
	expect(
		names.filter((name) => name === CHANNELS.localWriteChatFile),
	).toHaveLength(1);
});

it("the page never sends a directory: the save names a folder, a chat and a relative path", () => {
	const block = preload.slice(preload.indexOf("writeChatFile:"));
	const call = block.slice(0, block.indexOf("pushApproved"));
	expect(call).toContain("folder,");
	expect(call).toContain("sessionId,");
	expect(call).toContain("relativePath,");
	expect(call).not.toMatch(/directory|cwd/);
});

it("an image is read through the same checked registration, once", () => {
	expect(preload.match(/CHANNELS\.localReadChatImage/g)?.length).toBe(1);
	expect(ipc).toMatch(
		/CHANNELS\.localReadChatImage, \(event, value\) => \{\s*fromApp\(event\);/,
	);
	expect(host).not.toContain("CHANNELS.localReadChatImage");
	expect(main).not.toContain("CHANNELS.localReadChatImage");
});
