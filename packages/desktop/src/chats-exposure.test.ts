import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { CHANNELS } from "./channels.ts";

/**
 * `ytimesyDesktop.chats` (the local chat store's reads, phase 2) is reachable
 * only by the app's own origin, and only when the app runs with
 * YTIMESY_LOCAL_FIRST. Source lints in the style of window-security-lint.test.ts.
 */
const SOURCE = path.dirname(new URL(import.meta.url).pathname);
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const host = read("local", "host.ts");
const main = read("main.ts");

const READ_CHANNELS = [
	"chatsList",
	"chatsPage",
	"chatsSince",
	"chatsDetail",
	"chatsBlob",
	"chatsRememberView",
	"chatsSend",
	"chatsQueued",
] as const;

it("exposes `chats` only on the app's origin and only with the flag", () => {
	// The preload's one exposure runs inside the exact-origin check.
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	expect(preload).toMatch(/\.\.\.\(localFirst \? \{ chats \} : \{\}\)/);
	expect(preload).toMatch(/argument\(PRELOAD_ARGUMENT\.localFirst\) === "1"/);
	// main passes the argument only when the flag is set.
	expect(main).toMatch(
		/process\.env\.YTIMESY_LOCAL_FIRST\?\.trim\(\)\s*\?\s*\[`--\$\{PRELOAD_ARGUMENT\.localFirst\}=1`\]/,
	);
});

it("answers the reads only through handle(), which checks the sender, and only with the flag", () => {
	const block = host.slice(
		host.indexOf("if (env.YTIMESY_LOCAL_FIRST?.trim()) {"),
	);
	expect(block.length).toBeGreaterThan(0);
	for (const name of READ_CHANNELS) {
		expect(block).toContain(`handle(CHANNELS.${name},`);
		// Never registered outside that block, and never by a bare ipcMain call.
		expect(host.split(`CHANNELS.${name}`).length - 1).toBe(1);
		expect(preload).toContain(`CHANNELS.${name}`);
	}
	expect(host.match(/ipcMain\.handle\(/g)?.length).toBe(1);
	expect(main).not.toMatch(/CHANNELS\.chats/);
});

it("gives every read its own channel name", () => {
	const names = READ_CHANNELS.map((name) => CHANNELS[name]);
	expect(new Set(names).size).toBe(names.length);
	for (const name of names) expect(name).toMatch(/^ytimesy:chats-/);
});
