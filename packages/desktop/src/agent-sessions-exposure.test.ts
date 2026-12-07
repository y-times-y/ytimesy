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
	// Each refuses unless local storage is on (the three above and the import's one helper).
	expect(host.match(/!chatsGate\(\)\.active/g)?.length).toBe(4);
	expect(host.match(/ipcMain\.handle\(/g)?.length).toBe(1);
	expect(main).not.toMatch(/localAgentSessions/);
	const handle = host.slice(host.indexOf("const handle = <T>("));
	expect(handle.slice(0, 400)).toContain("input.fromApp(event)");
	expect(CHANNELS.localAgentSessions).toMatch(/^ytimesy:local-agent-sessions$/);
});

it("registers the bulk import's channels through the same checked handle, only with local storage on", () => {
	for (const name of [
		"localAgentSessionsImportStatus",
		"localAgentSessionsImportStart",
		"localAgentSessionsImportCancel",
	]) {
		expect(host).toContain(`importHandle(CHANNELS.${name},`);
		expect(preload).toContain(`CHANNELS.${name}`);
	}
	// The helper is the only way in, and it goes through handle().
	const helper = host.slice(host.indexOf("const importHandle = ("));
	expect(helper.slice(0, 400)).toContain("handle(channel");
	expect(helper.slice(0, 400)).toContain("!chatsGate().active");
	// Its progress goes only to the app's own pages.
	expect(host).toContain("sendToApp(CHANNELS.localAgentSessionsImportProgress");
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
		"agent-session-import.ts",
		"agent-sessions-run.ts",
		"agent-sessions-worker.ts",
	]) {
		const text = read("local", file);
		expect(text).not.toMatch(/\bfetch\(|node:https?|node:net|XMLHttpRequest/);
		expect(text).not.toMatch(/auth\.json|credentials|oauth_creds|keychain/i);
	}
});

it("registers the automatic sync's channels through the same checked, local-storage-gated helper", () => {
	for (const name of [
		"localAgentSessionsSyncStatus",
		"localAgentSessionsSyncSet",
		"localAgentSessionsSyncNudge",
	]) {
		expect(host).toContain(`importHandle(CHANNELS.${name},`);
		expect(preload).toContain(`CHANNELS.${name}`);
	}
	expect(host).toContain("sendToApp(CHANNELS.localAgentSessionsSyncProgress");
	// The page can ask for a look at start, on focus and on the timer; never anything else.
	expect(host).toMatch(
		/trigger !== "start" && trigger !== "focus" && trigger !== "tick"/,
	);
});

it("keeps the automatic sync off the network and off the server", () => {
	for (const file of [
		"session-sync.ts",
		"session-sync-core.ts",
		"session-sync-files.ts",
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
