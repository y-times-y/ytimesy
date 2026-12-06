import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CHANNELS } from "./channels.ts";

/**
 * `ytimesyDesktop.local.agentSessions` lists other agents' sessions (titles are
 * content). It is reachable only by the app's own page, through handle() (which
 * checks the sender frame's exact origin and refuses the built-in browser), and
 * nothing in its path may reach the network. Source lints in the style of
 * chats-exposure.test.ts.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const host = read("local", "host.ts");
const main = read("main.ts");

it("is registered once, through handle() which checks the sender", () => {
	for (const name of [
		"localAgentSessions",
		"localAgentSessionsPrepare",
		"localAgentSessionsPreview",
	]) {
		expect(host.match(new RegExp(`CHANNELS\\.${name}\\b`, "g"))?.length).toBe(
			1,
		);
		expect(host).toContain(`handle(CHANNELS.${name},`);
		expect(preload).toContain(`CHANNELS.${name}`);
	}
	// Both refuse unless local storage is on.
	expect(host.match(/!chatsGate\(\)\.active/g)?.length).toBe(3);
	expect(host.match(/ipcMain\.handle\(/g)?.length).toBe(1);
	expect(main).not.toMatch(/localAgentSessions/);
	const handle = host.slice(host.indexOf("const handle = <T>("));
	expect(handle.slice(0, 400)).toContain("input.fromApp(event)");
	expect(CHANNELS.localAgentSessions).toMatch(/^ytimesy:local-agent-sessions$/);
});

it("is exposed only by the preload's single exact-origin exposure", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const use = preload.indexOf("CHANNELS.localAgentSessions");
	expect(gate).toBeGreaterThan(-1);
	expect(use).toBeGreaterThan(gate);
	expect(preload.match(/exposeInMainWorld/g)?.length).toBe(1);
});

it("refuses the built-in browser and pages that are not the app (fromApp)", () => {
	const start = main.indexOf("function fromApp(");
	const body = main.slice(start, main.indexOf("\n}\n", start));
	expect(body).toContain("browser?.isBrowserContents(event.sender)");
	expect(body).toContain("appOriginFrom(url) !== APP_ORIGIN");
});

it("keeps its modules off the network and off credential files", () => {
	for (const file of [
		"agent-sessions.ts",
		"agent-sessions-run.ts",
		"agent-sessions-worker.ts",
	]) {
		const text = read("local", file);
		expect(text).not.toMatch(/\bfetch\(|node:https?|node:net|XMLHttpRequest/);
		expect(text).not.toMatch(/auth\.json|credentials|oauth_creds|keychain/i);
	}
});

it("keeps the readers off credential files", () => {
	const dir = path.join(SOURCE, "..", "..", "..", "src", "local-sessions");
	for (const file of fs.readdirSync(dir)) {
		if (!file.endsWith(".ts") || file.includes("test")) continue;
		const text = fs.readFileSync(path.join(dir, file), "utf8");
		expect(text, file).not.toMatch(
			/auth\.json|\.credentials|oauth_creds|\.netrc|keychain/i,
		);
	}
});
