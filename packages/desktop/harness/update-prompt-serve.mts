/**
 * The desktop update prompt end to end in the real (hidden) desktop app, with
 * a FAKE updater (the development hook, unpackaged runs only) and no feed:
 *
 *   HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/update-prompt-serve.mts
 *
 * The real prompt and the real Settings section are served on an own port
 * and driven through the preload bridge on throwaway profiles: Restart to update
 * (quitAndInstall asked with isForceRunAfter true; the app is never replaced),
 * Remind me later (saved, quiet after a relaunch), a running local chat
 * (the question, waiting, installing when it ends), the below-minimum
 * version (no Remind me later) and an app that does not update itself.
 * Window hidden; page screenshots only (CDP), never the screen.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { createServer, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const PORT = Number(process.env.HARNESS_PORT ?? 5241);
const base = fs.realpathSync(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-update-prompt-")),
);

const stubServerFns: Plugin = {
	name: "stub-server-fns",
	enforce: "pre",
	load(id) {
		const file = id.split("?")[0] as string;
		if (!/\.fn\.tsx?$/.test(file) || !file.includes("/src/")) return null;
		const names = [
			...fs
				.readFileSync(file, "utf8")
				.matchAll(/export (?:const|async function|function) (\w+)/g),
		].map((match) => match[1]);
		return names
			.map((name) => `export const ${name} = () => Promise.reject(new Error("harness"));`)
			.join("\n");
	},
};
// The app opens the origin's "/": that is this page.
const routes: Plugin = {
	name: "update-harness-routes",
	configureServer(server) {
		server.middlewares.use((request, _response, next) => {
			if (request.url === "/" || request.url?.startsWith("/?")) request.url = "/update-prompt.html";
			next();
		});
	},
};
const vite = await createServer({
	configFile: false,
	root: here,
	server: {
		port: PORT,
		strictPort: true,
		host: "127.0.0.1",
		fs: { allow: [path.resolve(here, "../../..")] },
	},
	resolve: {
		alias: [
			{ find: /^#\/(.*)$/, replacement: path.resolve(here, "../../../src/$1") },
			{ find: "@tanstack/react-start", replacement: path.join(here, "react-start.ts") },
		],
	},
	plugins: [stubServerFns, tailwindcss(), routes],
	logLevel: "warn",
});
await vite.listen();
const pageUrl = `http://localhost:${PORT}/update-prompt.html`;
console.log(`update prompt harness: ${pageUrl}  base ${base}`);

if (process.env.HARNESS_DRIVE !== "1") {
	console.log("Set HARNESS_DRIVE=1 to run the drive.");
	await vite.close();
	process.exit(0);
}

const playwright = await import("playwright-core");
type Page = import("playwright-core").Page;
const results: [string, boolean][] = [];
const check = (label: string, ok: boolean) => {
	results.push([label, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
let lastPage: import("playwright-core").Page | undefined;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Options = {
	profile: string;
	fake?: boolean;
	currentVersion?: string;
	busyFile?: string;
	stagedFile?: string;
};
const launch = async (options: Options) => {
	const userData = path.join(base, `profile-${options.profile}`);
	const log = path.join(base, `${options.profile}-update-calls.log`);
	const copy: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env))
		if (value !== undefined && !/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) copy[name] = value;
	const app = await playwright._electron.launch({
		executablePath: createRequire(import.meta.url)(path.join(desktop, "node_modules", "electron")) as string,
		args: [desktop, `--app-url=${pageUrl}`, `--user-data-dir=${userData}`, "--no-sandbox"],
		env: {
			...copy,
			YTIMESY_DEV_HIDE_WINDOW: "1",
			YTIMESY_DEV_MOCK_KEYCHAIN: "1",
			ELECTRON_ENABLE_LOGGING: "0",
			...(options.fake === false
				? {}
				: {
						YTIMESY_DEV_UPDATE_READY: "9.9.9",
						YTIMESY_DEV_UPDATE_LOG: log,
						...(options.currentVersion
							? { YTIMESY_DEV_UPDATE_CURRENT_VERSION: options.currentVersion }
							: {}),
						...(options.stagedFile ? { YTIMESY_DEV_UPDATE_STAGED_FILE: options.stagedFile } : {}),
						...(options.busyFile ? { YTIMESY_DEV_UPDATE_BUSY_FILE: options.busyFile } : {}),
					}),
		},
		timeout: 60_000,
	});
	const page = await app.firstWindow();
	page.on("pageerror", (error) => console.log(`[pageerror] ${error.message}`));
	page.on("console", (m) => process.env.HARNESS_DEBUG && console.log(`[console] ${m.text()}`));
	lastPage = page;
	const calls = () =>
		fs.existsSync(log)
			? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.call === "quitAndInstall")
			: [];
	return { app, page, calls, userData };
};
const prompt = (page: Page) => page.locator('[data-desktop-update="ready"]');
const text = (page: Page) => page.locator("body").innerText();
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(base, `${name}.png`) });
const noOutOfDate = async (page: Page) => !/out of date/i.test(await text(page));

try {
	// ---- 1. the prompt, Restart to update ------------------------------------------------
	const a = await launch({ profile: "install" });
	await prompt(a.page).waitFor({ timeout: 30_000 });
	const body = await prompt(a.page).innerText();
	check("prompt says 'Update ready: ytimesy 9.9.9'", body.includes("Update ready: ytimesy 9.9.9"));
	check("both buttons: Restart to update and Remind me later", (await a.page.getByRole("button", { name: "Restart to update" }).count()) >= 1 && (await a.page.getByRole("button", { name: "Remind me later" }).count()) === 1);
	check("no 'out of date' note", await noOutOfDate(a.page));
	check("detail is a tooltip, not text", !/restarts by itself/.test(body) && /restarts by itself/.test((await prompt(a.page).locator("div[title]").getAttribute("title")) ?? ""));
	await shot(a.page, "1-prompt");
	check("Settings row says 'Update ready: 9.9.9'", (await a.page.locator("[data-update-status]").innerText()).includes("Update ready: 9.9.9"));
	await shot(a.page, "1b-settings-ready");
	await prompt(a.page).getByRole("button", { name: "Restart to update" }).click();
	await a.page.locator('[data-desktop-update="updating"]').waitFor({ timeout: 2_000 });
	check("Updating… covers the window before the app is asked to quit", a.calls().length === 0 && (await a.page.locator('[data-desktop-update="updating"]').innerText()).includes("Updating…"));
	await shot(a.page, "1c-updating");
	await sleep(1500);
	check("Restart to update asks quitAndInstall(isSilent false, isForceRunAfter true), once", JSON.stringify(a.calls()) === JSON.stringify([{ call: "quitAndInstall", isSilent: false, isForceRunAfter: true }]));
	await a.app.close();

	// ---- 2. Remind me later: hides, saved, quiet after a relaunch --------------------
	const b = await launch({ profile: "later" });
	await prompt(b.page).waitFor({ timeout: 30_000 });
	await b.page.getByRole("button", { name: "Remind me later" }).click();
	await prompt(b.page).waitFor({ state: "detached", timeout: 10_000 });
	check("Remind me later hides the prompt", (await prompt(b.page).count()) === 0);
	await sleep(500);
	const prefs = JSON.parse(fs.readFileSync(path.join(b.userData, "preferences.json"), "utf8"));
	const hours = (prefs.updateSnooze.until - Date.now()) / 3_600_000;
	check("the snooze is saved for 9.9.9, about four hours", prefs.updateSnooze.version === "9.9.9" && hours > 3.9 && hours <= 4);
	check("Settings still says 'Update ready' after snoozing, with Restart to update", (await b.page.locator("[data-update-status]").innerText()).includes("Update ready") && (await b.page.getByRole("button", { name: "Restart to update" }).count()) === 1);
	await shot(b.page, "2-snoozed");
	await b.app.close();
	const b2 = await launch({ profile: "later" });
	await b2.page.locator("[data-update-status]").filter({ hasText: "Update ready" }).waitFor({ timeout: 30_000 });
	await sleep(1500);
	check("after a relaunch the update is ready again but the prompt stays quiet", (await prompt(b2.page).count()) === 0);
	check("the snoozed update was not installed", b2.calls().length === 0);
	await b2.app.close();

	// ---- 3. a running local chat ------------------------------------------------------
	const busyFile = path.join(base, "chat-running");
	fs.writeFileSync(busyFile, "");
	const c = await launch({ profile: "busy", busyFile });
	await prompt(c.page).waitFor({ timeout: 30_000 });
	await prompt(c.page).getByRole("button", { name: "Restart to update" }).click();
	await c.page.getByText("A chat is still running here. Update when it finishes?").waitFor({ timeout: 10_000 });
	check("Restart to update with a chat running asks first, with both choices", (await prompt(c.page).getByRole("button", { name: "Update when it finishes" }).count()) === 1 && (await c.page.getByRole("button", { name: "Cancel" }).count()) === 1);
	check("nothing was installed yet", c.calls().length === 0);
	await shot(c.page, "3-chat-running");
	await prompt(c.page).getByRole("button", { name: "Cancel" }).click();
	await c.page.getByText("Update ready: ytimesy 9.9.9").waitFor({ timeout: 10_000 });
	check("Cancel goes back to the update prompt", c.calls().length === 0);
	await prompt(c.page).getByRole("button", { name: "Restart to update" }).click();
	await prompt(c.page).getByRole("button", { name: "Update when it finishes" }).click();
	await c.page.getByText("Updating when your chat finishes").waitFor({ timeout: 10_000 });
	await shot(c.page, "3b-waiting");
	await sleep(1000);
	check("it waits while the chat runs", c.calls().length === 0);
	fs.rmSync(busyFile);
	for (let i = 0; i < 30 && c.calls().length === 0; i++) await sleep(200);
	check("when the chat ends it installs with isForceRunAfter true", JSON.stringify(c.calls()) === JSON.stringify([{ call: "quitAndInstall", isSilent: false, isForceRunAfter: true }]));
	await c.app.close();

	// ---- 4. below the minimum version ------------------------------------------------
	const d = await launch({ profile: "forced", currentVersion: "0.0.1" });
	await prompt(d.page).waitFor({ timeout: 30_000 });
	check("below the minimum: Restart to update only, no Remind me later", (await d.page.getByRole("button", { name: "Remind me later" }).count()) === 0 && (await prompt(d.page).getByRole("button", { name: "Restart to update" }).count()) === 1);
	check("the reason is in a tooltip", /security/i.test((await prompt(d.page).locator("div[title]").getAttribute("title")) ?? ""));
	check("no 'out of date' note", await noOutOfDate(d.page));
	await shot(d.page, "4-forced");
	await d.app.close();

	// ---- 4b. downloaded, not yet with the system's installer --------------------------
	const stagedFile = path.join(base, "staged");
	const s = await launch({ profile: "staging", stagedFile });
	await s.page.locator("[data-update-status]").filter({ hasText: "Downloading update" }).waitFor({ timeout: 30_000 });
	await sleep(1000);
	check("no restart is offered before the installer has the update", (await prompt(s.page).count()) === 0);
	fs.writeFileSync(stagedFile, "");
	await prompt(s.page).waitFor({ timeout: 10_000 });
	check("it is offered once the installer has it", (await prompt(s.page).getByRole("button", { name: "Restart to update" }).count()) === 1);
	await s.app.close();

	// ---- 5. an app that does not update itself ----------------------------------------
	const e = await launch({ profile: "off", fake: false });
	await sleep(4000);
	check("unpackaged without the hook: no prompt, only the version row", (await prompt(e.page).count()) === 0 && (await e.page.locator("[data-update-status]").count()) === 0);
	await e.app.close();
} catch (error) {
	console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
	if (process.env.HARNESS_DEBUG) console.log("PAGE:", await lastPage?.evaluate(() => `${location.href} ${typeof (window as any).ytimesyDesktop} ${JSON.stringify(Object.keys((window as any).ytimesyDesktop ?? {}))} ${document.body.innerText}`).catch((e) => String(e)));
	check("run completed", false);
}
console.log(`screenshots: ${base}/*.png`);
await vite.close();
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
