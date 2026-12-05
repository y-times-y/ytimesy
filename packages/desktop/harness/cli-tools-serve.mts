/**
 * The CLI manager end to end in the real (hidden) desktop app, with FAKE
 * CLIs and a FAKE registry, never the user's real tools or any real service:
 *
 *   HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/cli-tools-serve.mts
 *
 * A throwaway home holds fake `claude` (native install), `codex` (npm global,
 * with a fake `npm`) and `grok` (inside a fake app bundle) shell scripts on a
 * throwaway PATH; a loopback "registry" says what the newest versions are (and
 * can go offline). The real Command line tools section and the real picker
 * rows (LocalModels) are served on an own port and driven through the
 * preload bridge: outdated state, one-click update, a permission failure, a
 * model locked then unlocked, a bundled copy that cannot be updated and an
 * offline registry. The native update question is auto-accepted by the
 * development hook (unpackaged runs only). The window is hidden and only
 * page screenshots are taken (CDP), never the screen.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HARNESS_PORT ?? 5231);
const base = fs.realpathSync(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cli-harness-")),
);
const home = path.join(base, "home");
const state = path.join(base, "state");
fs.mkdirSync(state, { recursive: true });

// ---- fake CLIs ---------------------------------------------------------------

const put = (file: string, text: string, mode = 0o755) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, { mode });
};
const flag = (name: string, value: string) =>
	fs.writeFileSync(path.join(state, name), value);
const read = (name: string) =>
	fs.readFileSync(path.join(state, name), "utf8").trim();
const LATEST = { claude: "2.1.337", codex: "0.174.0", grok: "1.0.104" };
flag("claude.version", "2.1.300");
flag("codex.version", "0.150.0");
flag("grok.version", "1.0.2");
flag("claude.mode", "ok");
flag("npm.mode", "ok");
fs.writeFileSync(path.join(state, "commands.log"), "");
const log = `${state}/commands.log`;

const claudeReal = path.join(home, ".local", "share", "claude", "versions", "claude");
put(
	claudeReal,
	`#!/bin/sh
S="${state}"
case "$1" in
  --version) echo "$(cat $S/claude.version) (Claude Code)";;
  update)
    echo "claude $*" >> "${log}"
    if [ "$(cat $S/claude.mode)" = deny ]; then echo "EACCES: permission denied, open '/usr/local/bin/claude'" >&2; exit 1; fi
    echo "Checking for updates"; sleep 0.5
    echo "Downloading ${LATEST.claude}"; sleep 0.5
    echo "${LATEST.claude}" > $S/claude.version
    echo "Installed";;
esac
`,
);
const claudeLink = path.join(home, ".local", "bin", "claude");
fs.mkdirSync(path.dirname(claudeLink), { recursive: true });
fs.symlinkSync(claudeReal, claudeLink);

const npmRoot = path.join(base, "npm-global");
put(
	path.join(npmRoot, "lib", "node_modules", "@openai", "codex", "bin", "codex"),
	`#!/bin/sh
case "$1" in --version) echo "codex-cli $(cat "${state}/codex.version")";; esac
`,
);
fs.mkdirSync(path.join(npmRoot, "bin"), { recursive: true });
fs.symlinkSync(
	path.join(npmRoot, "lib", "node_modules", "@openai", "codex", "bin", "codex"),
	path.join(npmRoot, "bin", "codex"),
);
put(
	path.join(npmRoot, "bin", "npm"),
	`#!/bin/sh
echo "npm $*" >> "${log}"
if [ "$(cat "${state}/npm.mode")" = deny ]; then
  echo "npm ERR! code EACCES" >&2; echo "npm ERR! syscall mkdir" >&2; exit 243
fi
echo "added 1 package"; sleep 0.5
echo "${LATEST.codex}" > "${state}/codex.version"
`,
);

const bundledBin = path.join(base, "Fake.app", "Contents", "Resources", "bin");
put(
	path.join(bundledBin, "grok"),
	`#!/bin/sh
case "$1" in
  --version) echo "grok $(cat "${state}/grok.version")";;
  *) echo "grok $*" >> "${log}";;
esac
`,
);

// ---- the fake registry (loopback) ----------------------------------------------

let registryOffline = process.env.HARNESS_OFFLINE === "1";
const registry = http.createServer((request, response) => {
	if (registryOffline) return request.socket.destroy();
	const url = decodeURIComponent(request.url ?? "");
	const table: Record<string, [string, string]> = {
		"/@anthropic-ai/claude-code/latest": ["@anthropic-ai/claude-code", LATEST.claude],
		"/@openai/codex/latest": ["@openai/codex", LATEST.codex],
		"/@xai-official/grok/latest": ["@xai-official/grok", LATEST.grok],
	};
	const hit = table[url];
	if (!hit) {
		response.writeHead(404);
		return response.end("{}");
	}
	response.setHeader("content-type", "application/json");
	response.end(JSON.stringify({ name: hit[0], version: hit[1] }));
});
await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
const registryUrl = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;

// ---- the page: the real components, served on an own port -----------------------

const routes: Plugin = {
	name: "cli-harness",
	configureServer(server) {
		server.middlewares.use((request, _response, next) => {
			if (request.url === "/" || request.url?.startsWith("/?"))
				request.url = "/cli-tools.html";
			next();
		});
	},
};
// The page's server functions are not needed: any `*.fn` module is stubbed with
// its own export names, so the picker's imports load without a server.
const stubServerFns: Plugin = {
	name: "stub-server-fns",
	enforce: "pre",
	load(id) {
		const file = id.split("?")[0] as string;
		if (!/\.fn\.ts$/.test(file) || !file.includes("/src/")) return null;
		const names = [
			...fs.readFileSync(file, "utf8").matchAll(/export (?:const|async function|function) (\w+)/g),
		].map((match) => match[1]);
		return names
			.map((name) => `export const ${name} = () => Promise.reject(new Error("harness"));`)
			.join("\n");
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
	plugins: [stubServerFns, routes],
	logLevel: "warn",
});
await vite.listen();
const pageUrl = `http://localhost:${PORT}/cli-tools.html`;
console.log(`CLI tools harness: ${pageUrl}  registry ${registryUrl}  base ${base}`);

const desktop = path.resolve(here, "..");
const env = (userData: string): Record<string, string> => {
	const copy: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env))
		if (value !== undefined && !/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) copy[name] = value;
	return {
		...copy,
		HOME: home,
		SHELL: "/usr/bin/false",
		PATH: `${path.join(npmRoot, "bin")}:${bundledBin}:/usr/bin:/bin`,
		XDG_CONFIG_HOME: path.join(base, "config"),
		YTIMESY_CLAUDE_BIN: claudeLink,
		YTIMESY_DEV_CLI_REGISTRY: registryUrl,
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_DEV_MOCK_KEYCHAIN: "1",
		ELECTRON_ENABLE_LOGGING: "0",
		HARNESS_USER_DATA: userData,
	};
};

async function shutdown(code: number) {
	await vite.close();
	registry.close();
	process.exit(code);
}

if (process.env.HARNESS_DRIVE !== "1") {
	console.log("Set HARNESS_DRIVE=1 to run the drive.");
	await shutdown(0);
}

const playwright = await import("playwright-core");
type Page = import("playwright-core").Page;
const results: [string, boolean][] = [];
const check = (label: string, ok: boolean) => {
	results.push([label, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
const launch = async (name: string) => {
	const userData = path.join(base, `profile-${name}`);
	const app = await playwright._electron.launch({
		executablePath: createRequire(import.meta.url)(path.join(desktop, "node_modules", "electron")) as string,
		args: [desktop, `--app-url=${pageUrl}`, `--user-data-dir=${userData}`, "--no-sandbox"],
		env: env(userData),
		timeout: 60_000,
	});
	const page = await app.firstWindow();
	return { app, page };
};
const row = (page: Page, id: string) => page.locator(`li[data-cli="${id}"]`);
const meta = (page: Page, id: string) => row(page, id).locator("[data-cli-meta]");
const shot = (page: Page, name: string) =>
	page.screenshot({ path: path.join(base, `${name}.png`) });
const pickerRow = (page: Page, text: string) =>
	page.locator("#picker .model-picker-row", { hasText: text });
const commands = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean);

try {
	// ---- 1. outdated state, locked models ---------------------------------------
	const first = await launch("a");
	const page = first.page;
	page.on("pageerror", (error) => console.log(`[pageerror] ${error.message}`));
	await meta(page, "claude").filter({ hasText: "2.1.300" }).waitFor({ timeout: 30_000 });
	await page.locator('li[data-cli="claude"] .settings-badge', { hasText: "Update available" }).waitFor({ timeout: 15_000 });
	check("Claude Code: 2.1.300 -> 2.1.337, Update available with one button", (await meta(page, "claude").innerText()).includes("2.1.300 → 2.1.337") && (await row(page, "claude").getByRole("button", { name: "Update" }).count()) === 1);
	check("Codex (npm global): 0.150.0, Update available", (await meta(page, "codex").innerText()).includes("0.150.0 → 0.174.0"));
	check("Grok (inside another app): cannot be updated here, says which app, no button", (await meta(page, "grok").innerText()).includes("part of Fake") && (await row(page, "grok").getByRole("button", { name: "Update" }).count()) === 0);
	check("the picker locks the models 2.1.300 cannot start, with short copy and Update", (await pickerRow(page, "Fable 5.2").innerText()).includes("Needs a newer Claude Code") && (await pickerRow(page, "Mythos 5.2").getByRole("button", { name: "Update" }).count()) === 1);
	check("the model any CLI starts stays selectable", (await pickerRow(page, "Sonnet 5.5").getByRole("button", { name: "Update" }).count()) === 0);
	await shot(page, "1-outdated");

	// ---- 2. update failure: permission denied ---------------------------------------
	flag("claude.mode", "deny");
	await row(page, "claude").getByRole("button", { name: "Update" }).click();
	await page.locator("[data-cli-error]").first().waitFor({ timeout: 30_000 });
	const failure = await row(page, "claude").locator("[data-cli-error]").innerText();
	check("permission denied is shown with the real reason and the command for a terminal", /Permission denied/.test(failure) && failure.includes("claude update"));
	check("version unchanged after a failed update", (await meta(page, "claude").innerText()).includes("2.1.300"));
	check("models stay locked after a failed update", (await pickerRow(page, "Fable 5.2").innerText()).includes("Needs a newer Claude Code"));
	await shot(page, "2-failed");
	await row(page, "claude").getByRole("button", { name: "Dismiss" }).click();

	// ---- 3. one-click update success, models unlock without a restart ---------------
	flag("claude.mode", "ok");
	const progress: string[] = [];
	await page.exposeFunction("harnessProgress", (line: string) => progress.push(line));
	await page.evaluate(() => {
		window.ytimesyDesktop?.local?.cliTools?.onProgress((p: { line: string }) =>
			(window as unknown as { harnessProgress: (l: string) => void }).harnessProgress(p.line),
		);
	});
	await pickerRow(page, "Fable 5.2").getByRole("button", { name: "Update" }).click();
	await page.locator('li[data-cli="claude"] .settings-badge', { hasText: "Up to date" }).waitFor({ timeout: 30_000 });
	check("the update streamed short progress lines", progress.includes("Checking for updates") && progress.includes("Downloading 2.1.337"));
	check("Claude Code reads 2.1.337 afterwards, Up to date", (await meta(page, "claude").innerText()).includes("2.1.337"));
	await pickerRow(page, "Fable 5.2").waitFor();
	check("the locked models unlocked with no restart", (await pickerRow(page, "Fable 5.2").getByRole("button", { name: "Update" }).count()) === 0 && !(await pickerRow(page, "Fable 5.2").innerText()).includes("Needs a newer"));
	check("the update ran exactly `claude update`", commands().filter((line) => line.startsWith("claude")).join("|") === "claude update|claude update");
	await shot(page, "3-updated");

	// ---- 4. Codex through npm: denied, then allowed -----------------------------------
	flag("npm.mode", "deny");
	await row(page, "codex").getByRole("button", { name: "Update" }).click();
	await page.locator('li[data-cli="codex"] [data-cli-error]').waitFor({ timeout: 30_000 });
	check("npm permission failure: no sudo, the manual command is shown", /Permission denied/.test(await row(page, "codex").locator("[data-cli-error]").innerText()) && (await row(page, "codex").locator("[data-cli-error]").innerText()).includes("npm install -g @openai/codex@latest"));
	flag("npm.mode", "ok");
	await row(page, "codex").getByRole("button", { name: "Dismiss" }).click();
	await row(page, "codex").getByRole("button", { name: "Update" }).click();
	await page.locator('li[data-cli="codex"] .settings-badge', { hasText: "Up to date" }).waitFor({ timeout: 30_000 });
	check("Codex updated through the allow-listed npm command", commands().includes("npm install -g @openai/codex@latest") && !commands().some((line) => /sudo/.test(line)));

	// ---- 5. the bundled copy is never touched ------------------------------------------
	check("the bundled Grok was never run with an update", !commands().some((line) => line.startsWith("grok")));
	await shot(page, "4-final");
	await first.app.close();

	// ---- 6. offline registry on a fresh profile --------------------------------------------
	registryOffline = true;
	flag("claude.version", "2.1.300");
	const second = await launch("b");
	await meta(second.page, "claude").filter({ hasText: "2.1.300" }).waitFor({ timeout: 30_000 });
	await new Promise((resolve) => setTimeout(resolve, 1500));
	const claudeBadge = await row(second.page, "claude").locator(".settings-badge").count();
	check("offline: versions still shown, no Update available / Up to date claim", claudeBadge === 0 && (await row(second.page, "claude").getByRole("button", { name: "Update" }).count()) === 0);
	check("offline: the picker still gates by the installed version", (await pickerRow(second.page, "Fable 5.2").innerText()).includes("Needs a newer Claude Code"));
	await shot(second.page, "5-offline");
	await second.app.close();
} catch (error) {
	console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
	check("run completed", false);
}
console.log(`screenshots: ${base}/*.png`);
await shutdown(results.every(([, ok]) => ok) ? 0 : 1);
