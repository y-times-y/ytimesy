import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CHANNELS, PRELOAD_ARGUMENT } from "./channels.ts";

/**
 * `ytimesyDesktop.chats` (the local chat store's reads, phase 2) is reachable
 * only by the app's own origin. The preload always exposes it (an installed app
 * has no environment variable); the MAIN process decides when it answers, from
 * what the server says about the user's rollout and the store being open.
 * Source lints in the style of window-security-lint.test.ts.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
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
	"chatsSearch",
	"chatsRememberView",
	"chatsHide",
	"chatsMoveToComputer",
	"chatsSend",
	"chatsQueued",
	"chatsStop",
	"chatsWakes",
	"chatsReady",
	"chatsUsage",
] as const;

it("exposes `chats` only on the app's origin, with no environment flag", () => {
	// The preload's one exposure runs inside the exact-origin check.
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
	expect(preload).toMatch(/^\t\tchats,$/m);
	expect(preload).not.toMatch(/localFirst/);
	expect(preload).not.toMatch(/YTIMESY_LOCAL_FIRST/);
	// Nothing about the rollout travels as a preload argument any more.
	expect(Object.keys(PRELOAD_ARGUMENT)).not.toContain("localFirst");
	expect(main).not.toMatch(/YTIMESY_LOCAL_FIRST/);
});

it("answers the reads only through handle(), which checks the sender, and only while the main process says the store is in use", () => {
	for (const name of READ_CHANNELS) {
		expect(host).toContain(`handle(CHANNELS.${name},`);
		// Registered once, and never by a bare ipcMain call.
		expect(host.split(`CHANNELS.${name}`).length - 1).toBe(1);
		expect(preload).toContain(`CHANNELS.${name}`);
	}
	expect(host.match(/ipcMain\.handle\(/g)?.length).toBe(1);
	expect(main).not.toMatch(/CHANNELS\.chats/);
	// The runner is reachable for the page's reads only through the gate, which
	// the main process computes from its own server query and store state.
	expect(host).toMatch(
		// (A second argument, the stalled-send report, may follow the gate.)
		/createChatsCall\(\(\) => \(chatsGate\(\)\.active \? worker : null\)[,)]/,
	);
	// The state the page reads is answered through handle() too, and the
	// channel carries no argument the page could use to claim anything.
	expect(host).toMatch(/handle\(CHANNELS\.chatsState, \(\) => chatsGate\(\)\)/);
});

it("asks the server itself, with the device identity, and never takes the rollout from the page", () => {
	// The ask (local-first and local-only come in one answer) is the app's own.
	expect(host).toContain("askServerFlags({");
	expect(host).toMatch(/identity: device\.identity/);
	// No handler passes the page's value into the rollout or the local-only mode.
	expect(host).not.toMatch(/serverRollout = \{[^}]*value\b[^}]*\(value/);
	expect(host).not.toMatch(/serverLocalOnly = \{[^}]*\(value/);
	expect(host.match(/serverRollout = \{/g)?.length).toBe(1);
	expect(host.match(/serverLocalOnly = \{/g)?.length).toBe(1);
});

it("gives every read its own channel name", () => {
	const names = READ_CHANNELS.map((name) => CHANNELS[name]);
	expect(new Set(names).size).toBe(names.length);
	for (const name of names) expect(name).toMatch(/^ytimesy:chats-/);
	expect(CHANNELS.chatsState).toBe("ytimesy:chats-state");
});

it("refuses a new chat's first local send while the server does not have the user on the rollout", () => {
	expect(host).toMatch(/newChat\?: unknown/);
	expect(host).toMatch(/!chatsGate\(\)\.newChats/);
	expect(host).toContain('reason: "rollout-off"');
});
