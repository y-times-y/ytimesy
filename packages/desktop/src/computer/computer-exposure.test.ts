import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CHANNELS } from "../channels.ts";

/**
 * Opt-in computer use is reachable only by the app's own page, through the
 * sender-checked registration, on a Mac. Nothing an agent can call turns the
 * switch on or answers the approval dialog. Source lints in the style of
 * memory-exposure.test.ts.
 */
const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts: string[]) =>
	fs.readFileSync(path.join(SOURCE, ...parts), "utf8");
const preload = read("preload.ts");
const ipc = read("computer", "ipc.ts");
const main = read("main.ts");
const CALLS = [
	"computerStatus",
	"computerSetEnabled",
	"computerRefresh",
	"computerOpenPane",
	"computerAudit",
	"computerClearAudit",
	"computerAlways",
	"computerRemoveAlways",
	"computerStop",
	"computerHandBack",
	"computerBanner",
	"computerEvent",
] as const;

it("is exposed once each, inside the preload's exact-origin check, and only on a Mac", () => {
	const gate = preload.indexOf("window.location.origin === appOrigin");
	const expose = preload.indexOf("exposeInMainWorld");
	expect(gate).toBeGreaterThan(-1);
	expect(expose).toBeGreaterThan(gate);
	for (const call of CALLS)
		expect(
			preload.match(new RegExp(`CHANNELS\\.${call}\\b`, "g"))?.length,
			// The event is listened to and un-listened to.
		).toBe(call === "computerEvent" ? 2 : 1);
	expect(preload).toMatch(
		/process\.platform === "darwin" \|\|\s+process\.argv\.includes\(`--\$\{PRELOAD_ARGUMENT\.devComputer\}`\)\s+\? \{ computer \}/,
	);
});

it("answers each call only for the app's own page", () => {
	const handlers = ipc.match(/ipcMain\.(handle|on)\(/g)?.length ?? 0;
	expect(handlers).toBe(11);
	expect(ipc.match(/fromApp\(event\)/g)?.length).toBe(11);
	for (const call of CALLS.filter((c) => c !== "computerEvent"))
		expect(ipc.match(new RegExp(`CHANNELS\\.${call}\\b`, "g"))?.length).toBe(1);
});

it("takes a switch value only as a boolean", () => {
	expect(ipc).toMatch(/typeof enabled !== "boolean"/);
});

it("has unique channel names, all namespaced", () => {
	const values = CALLS.map((call) => CHANNELS[call]);
	expect(new Set(values).size).toBe(values.length);
	for (const value of values) expect(value).toMatch(/^ytimesy:computer-/);
});

it("is registered by the main process and shut down with the app", () => {
	expect(main).toMatch(/registerComputerIpc\(/);
	expect(main).toMatch(/computer\??\.shutdown\(\)/);
});

it("is never reachable from the agent's loopback tools or the browser", () => {
	const mcp = fs.readFileSync(
		path.join(
			SOURCE,
			"..",
			"..",
			"..",
			"src",
			"server",
			"jobs",
			"local-browser-mcp.ts",
		),
		"utf8",
	);
	expect(mcp).not.toMatch(/computerSetEnabled|computer-set-enabled/);
	expect(
		fs.readFileSync(path.join(SOURCE, "browser", "ipc.ts"), "utf8"),
	).not.toMatch(/CHANNELS\.computer/);
});
