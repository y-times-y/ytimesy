import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A lint for the page's isolation: every window runs the web app in a sandboxed,
 * context-isolated renderer with no Node, and nothing may loosen it. The
 * bridge (`window.ytimesyDesktop`) reaches the machine's folders and keys, so
 * a page that could escape would own the computer.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const main = fs.readFileSync(path.join(SOURCE, "main.ts"), "utf8");
const builder = fs.readFileSync(
	path.join(SOURCE, "..", "electron-builder.yml"),
	"utf8",
);

/** The text of each `new BrowserWindow(...)` argument, by bracket matching. */
function browserWindowOptions(code: string) {
	const found: string[] = [];
	const pattern = /new\s+BrowserWindow\s*\(/g;
	for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
		let depth = 1;
		let end = match.index + match[0].length;
		while (end < code.length && depth > 0) {
			if (code[end] === "(") depth++;
			if (code[end] === ")") depth--;
			end++;
		}
		found.push(code.slice(match.index + match[0].length, end - 1));
	}
	return found;
}

it("opens every window sandboxed, isolated and without Node", () => {
	const windows = browserWindowOptions(main);
	expect(windows.length).toBeGreaterThan(0);
	for (const options of windows) {
		expect(options).toMatch(/sandbox\s*:\s*true/);
		expect(options).toMatch(/contextIsolation\s*:\s*true/);
		expect(options).toMatch(/nodeIntegration\s*:\s*false/);
		expect(options).toMatch(/webSecurity\s*:\s*true/);
	}
	for (const loosened of [
		/nodeIntegration\s*:\s*true/,
		/nodeIntegrationInSubFrames\s*:\s*true/,
		/nodeIntegrationInWorker\s*:\s*true/,
		/contextIsolation\s*:\s*false/,
		/sandbox\s*:\s*false/,
		/webSecurity\s*:\s*false/,
		/allowRunningInsecureContent\s*:\s*true/,
		/webviewTag\s*:\s*true/,
		/enableRemoteModule/,
		/experimentalFeatures\s*:\s*true/,
	])
		expect(main).not.toMatch(loosened);
});

it("refuses webviews, new windows by script and every permission but three", () => {
	expect(main).toMatch(/will-attach-webview[\s\S]{0,80}preventDefault/);
	expect(main).toMatch(/setWindowOpenHandler/);
	expect(main).toMatch(/setPermissionRequestHandler/);
	expect(main).toMatch(/setPermissionCheckHandler/);
	expect(main).toMatch(
		/ALLOWED_PERMISSIONS = new Set\(\[\s*"notifications",\s*"clipboard-sanitized-write",\s*"fullscreen",?\s*\]\)/,
	);
});

it("ships with Node's run-as-node, options and inspector switches fused off", () => {
	for (const fuse of [
		"runAsNode: false",
		"enableNodeOptionsEnvironmentVariable: false",
		"enableNodeCliInspectArguments: false",
		"onlyLoadAppFromAsar: true",
		"enableEmbeddedAsarIntegrityValidation: true",
	])
		expect(builder).toContain(fuse);
	// Left unset on purpose: turning it off blanked the app's own pages once.
	expect(builder).not.toMatch(/^\s*grantFileProtocolExtraPrivileges:/m);
});

it("answers every bridge call only for the app's own page", () => {
	// Each ipcMain handler in the main process and in local/host.ts checks the
	// sender: fromApp() (handle) or the sender frame's url (on).
	const host = fs.readFileSync(path.join(SOURCE, "local", "host.ts"), "utf8");
	// Every local.* channel goes through handle(), which calls fromApp first.
	expect(host).toMatch(
		/ipcMain\.handle\(channel, async \(event, value: unknown\) => \{\s*input\.fromApp\(event\);/,
	);
	expect(host.match(/ipcMain\.handle\(/g)?.length).toBe(1);
	for (const match of host.matchAll(/ipcMain\.on\([\s\S]*?\n\t\}\);/g))
		expect(match[0]).toMatch(/isAppUrl\(url\)/);
	const mainBridge = main.slice(main.indexOf("function registerBridge"));
	for (const match of mainBridge.matchAll(
		/ipcMain\.handle\(([^,]+),\s*\(event[^)]*\)\s*=>\s*\{\s*(\w+)\(/g,
	))
		expect(match[2], match[1]).toBe("fromApp");
});
