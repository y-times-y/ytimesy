import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A lint for the built-in browser's isolation, like window-security-lint.test.ts
 * is for the app's window. The browser loads arbitrary sites, so nothing here
 * may give a page the app's preload, Node, a permission, a download or a
 * certificate bypass, and only the app's own pages may call its IPC.
 */
const BROWSER = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.join(BROWSER, "..");
const read = (file: string) => fs.readFileSync(file, "utf8");
/** Source without comments, so a comment cannot trip or satisfy a check. */
const code = (file: string) =>
	read(file)
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:])\/\/.*$/gm, "$1");

const files = fs
	.readdirSync(BROWSER)
	.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
	.map((name) => path.join(BROWSER, name));
const controller = code(path.join(BROWSER, "controller.ts"));
const ipc = code(path.join(BROWSER, "ipc.ts"));
const main = code(path.join(DESKTOP, "main.ts"));

describe("the built-in browser's pages", () => {
	it("are made only with the browser's own web preferences", () => {
		const made = [
			...controller.matchAll(/new\s+WebContentsView\s*\(([\s\S]*?)\)\s*;/g),
		];
		expect(made.length).toBe(1);
		expect(made[0]?.[1]).toMatch(/webPreferences:\s*browserWebPreferences\(\)/);
		for (const file of files) {
			const text = code(file);
			expect(text, file).not.toMatch(/new\s+BrowserWindow\s*\(/);
			expect(text, file).not.toMatch(/new\s+BrowserView\s*\(/);
			// No preload key, no preload file, no session preload, in any browser source.
			expect(text, file).not.toMatch(/preload/i);
			expect(text, file).not.toMatch(/ytimesyDesktop/);
			expect(text, file).not.toMatch(/contextBridge/);
			expect(text, file).not.toMatch(/PRELOAD_ARGUMENT/);
		}
	});

	it("never loosen the page's isolation", () => {
		for (const file of files)
			for (const loosened of [
				/nodeIntegration\s*:\s*true/,
				/nodeIntegrationInSubFrames\s*:\s*true/,
				/contextIsolation\s*:\s*false/,
				/sandbox\s*:\s*false/,
				/webSecurity\s*:\s*false/,
				/allowRunningInsecureContent\s*:\s*true/,
				/webviewTag\s*:\s*true/,
				/experimentalFeatures\s*:\s*true/,
				/enableRemoteModule/,
				/ignore-certificate-errors/,
				/certificate-error/,
				/setCertificateVerifyProc/,
				/setPermissionCheckHandler\(\s*\(\)\s*=>\s*true/,
			])
				expect(code(file), `${path.basename(file)} ${loosened}`).not.toMatch(
					loosened,
				);
	});

	it("run in their own session with permissions denied, downloads blocked and requests sorted", () => {
		expect(controller).toMatch(/session\.fromPartition\(BROWSER_PARTITION\)/);
		expect(controller).toMatch(/setPermissionRequestHandler/);
		expect(controller).toMatch(/setPermissionCheckHandler/);
		expect(controller).toMatch(
			/setDevicePermissionHandler\(\(\)\s*=>\s*false\)/,
		);
		expect(controller).toMatch(
			/"will-download",\s*\(event\)\s*=>\s*event\.preventDefault\(\)/,
		);
		expect(controller).toMatch(/webRequest\.onBeforeRequest/);
		expect(controller).toMatch(/requestVerdict\(/);
		// A script's new window and every main-frame move go through the policy and load in the same view.
		expect(controller).toMatch(
			/setWindowOpenHandler[\s\S]{0,120}action:\s*"deny"/,
		);
		expect(controller).toMatch(/"will-navigate"/);
		expect(controller).toMatch(/"will-redirect"/);
		expect(controller).toMatch(/devtools-opened/);
	});

	it("do not get the app's own page rules, and never count as the app", () => {
		// main.ts: the app's navigation guard skips the browser's pages; the bridge refuses them.
		expect(main).toMatch(/browser\?\.isBrowserContents\(contents\)\)\s*return/);
		expect(main).toMatch(
			/function fromApp\([\s\S]*?browser\?\.isBrowserContents\(event\.sender\)[\s\S]*?throw/,
		);
	});
});

describe("the Browser panel's IPC", () => {
	it("answers only the app's own page", () => {
		const handlers = ipc.match(/ipcMain\.(handle|on)\(/g) ?? [];
		// Every channel is registered through `send` (checks fromApp) or handle() that calls fromApp first.
		expect(ipc).toMatch(
			/const send =[\s\S]*?ipcMain\.on\(channel,[\s\S]*?fromApp\(event\)/,
		);
		const direct = [
			...ipc.matchAll(
				/ipcMain\.handle\([^,]+,\s*async\s*\(event[^)]*\)\s*=>\s*\{\s*(\w+)\(/g,
			),
		];
		expect(handlers.length).toBeGreaterThan(0);
		expect(direct.length).toBe((ipc.match(/ipcMain\.handle\(/g) ?? []).length);
		for (const match of direct) expect(match[1]).toBe("fromApp");
	});

	it("is not reachable from a channel the browser's pages could be given", () => {
		for (const file of files)
			if (!file.endsWith("ipc.ts"))
				expect(code(file), file).not.toMatch(/ipcRenderer/);
	});
});

describe("the browser helper and its DevTools bridge", () => {
	const bridge = code(path.join(BROWSER, "cdp-bridge.ts"));
	const tools = code(path.join(BROWSER, "tools.ts"));
	const service = code(path.join(BROWSER, "service.ts"));

	it("has a bridge that listens on this computer only, behind a token and a Host check", () => {
		const listens = [...bridge.matchAll(/\.listen\(([^)]*)\)/g)];
		expect(listens.length).toBe(1);
		expect(listens[0]?.[1]).toMatch(/"127\.0\.0\.1"/);
		expect(bridge).not.toMatch(/0\.0\.0\.0|"::"/);
		expect(bridge).toMatch(/randomBytes\(32\)/);
		expect(bridge).toMatch(/timingSafeEqual/);
	});

	it("starts the bridge only for a chat's own page, from the controller", () => {
		for (const file of files) {
			const name = path.basename(file);
			if (name === "cdp-bridge.ts") continue;
			const text = code(file);
			const uses = /startCdpBridge\(/.test(text);
			expect(uses, name).toBe(name === "controller.ts");
		}
		expect(controller).toMatch(/debugger:\s*contents\.debugger/);
		// The same address policy as the agent's own open and the address bar.
		expect(controller).toMatch(/checkAddress:[^\n]*service\.checkAddress/);
	});

	it("starts the helper process in one place, with a fixed argument and a minimal environment", () => {
		for (const file of files) {
			const name = path.basename(file);
			if (name === "tools.ts") continue;
			expect(code(file), name).not.toMatch(
				/child_process|\bspawn\(|\bexecFile\(|\bexec\(/,
			);
		}
		expect(tools).toMatch(/\["mcp"\]/);
		expect(tools).not.toMatch(/shell\s*:\s*true/);
		expect(tools).not.toMatch(/process\.env/);
		expect(tools).toMatch(/env:\s*\{\s*BU_CDP_WS:[^}]*BH_HOME:[^}]*\}/);
	});

	it("lets a call through only for a running turn the user has not taken over, and ends the helper with Stop, the turn and the page", () => {
		expect(service).toMatch(/state\.turnId !== turnId/);
		expect(service).toMatch(/if \(state\.userControl\)/);
		for (const end of ["endTurn", "takeControl", "closePage"])
			expect(service, end).toMatch(
				new RegExp(`${end}\\([^)]*\\)\\s*\\{[\\s\\S]*?closeTools\\(state\\)`),
			);
	});

	it("does not open the app's own remote-debugging port", () => {
		for (const file of [...files, path.join(DESKTOP, "main.ts")])
			expect(code(file), file).not.toMatch(
				/appendSwitch\(\s*["']remote-debugging/,
			);
	});
});
