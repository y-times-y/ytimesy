/**
 * Auto-update end to end on Linux (src/updates.ts): an installed AppImage
 * finds a newer version on its feed, downloads it in the background, and
 * becomes that version when it quits, never before.
 *
 *   pnpm dist (version A) and electron-builder -c.extraMetadata.version=B
 *     -c.directories.output=release-next (version B), then:
 *   HARNESS_APP=release/ytimesy-A-linux-x86_64.AppImage \
 *   HARNESS_NEXT=release-next \
 *   xvfb-run -a node --import tsx packages/desktop/harness/update-serve.mts
 *
 * The feed is local (YTIMESY_UPDATE_URL), with the update file's URL made
 * absolute as the release workflow makes it. Exits 0 or 1.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.HARNESS_PORT ?? 5299);
const FEED = `http://127.0.0.1:${PORT}`;
const old = path.resolve(process.env.HARNESS_APP ?? "");
const next = path.resolve(process.env.HARNESS_NEXT ?? "");
if (!fs.existsSync(old) || !fs.existsSync(next))
	throw new Error("Set HARNESS_APP (the AppImage) and HARNESS_NEXT (the newer build's folder).");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-update-harness-"));
// The "installed" app: a copy the updater may replace.
const installed = path.join(base, "ytimesy.AppImage");
fs.copyFileSync(old, installed);
fs.chmodSync(installed, 0o755);
const nextImage = fs.readdirSync(next).find((name) => name.endsWith(".AppImage"));
if (!nextImage) throw new Error("No AppImage in HARNESS_NEXT.");
// As the release workflow does: the installer's URL made absolute.
const feedFile = fs
	.readFileSync(path.join(next, "latest-linux.yml"), "utf8")
	.replace(/^(\s*-?\s*url: )(?!http)(\S+)$/gm, `$1${FEED}/files/$2`)
	.replace(/^(path: )(?!http)(\S+)$/gm, `$1${FEED}/files/$2`);

const requests: string[] = [];
const page = `<!doctype html><meta charset="utf-8"><body style="background:#0b0b0c;color:#eee;font:15px system-ui">
<p id="version"></p><p id="events"></p><script>
const d = window.ytimesyDesktop;
document.getElementById("version").textContent = "version " + (d ? d.appVersion : "none");
d?.onAppEvent?.((name) => { document.getElementById("events").textContent += " " + name; });
</script>`;
const server = http.createServer((req, res) => {
	const url = new URL(req.url ?? "/", FEED);
	requests.push(url.pathname);
	if (url.pathname === "/latest-linux.yml") {
		res.writeHead(200, { "content-type": "text/yaml" }).end(feedFile);
		return;
	}
	if (url.pathname === `/files/${nextImage}`) {
		res.writeHead(200, {
			"content-type": "application/octet-stream",
			"content-length": fs.statSync(path.join(next, nextImage)).size,
		});
		fs.createReadStream(path.join(next, nextImage)).pipe(res);
		return;
	}
	res.writeHead(200, { "content-type": "text/html" }).end(page);
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));

const playwright = await import("playwright-core");
async function launch(debugPort: number) {
	const child = spawn(
		installed,
		[`--app-url=${FEED}`, `--remote-debugging-port=${debugPort}`, "--no-sandbox"],
		{
			env: {
				...process.env,
				APPIMAGE_EXTRACT_AND_RUN: "1",
				YTIMESY_UPDATE_URL: FEED,
				XDG_CONFIG_HOME: path.join(base, "config"),
			},
			stdio: "ignore",
		},
	);
	let browser: import("playwright-core").Browser | null = null;
	for (let i = 0; i < 60 && !browser; i++) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		browser = await playwright.chromium
			.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 5_000 })
			.catch(() => null);
	}
	if (!browser) throw new Error("The app did not start.");
	let window: import("playwright-core").Page | undefined;
	for (let i = 0; i < 40 && !window; i++) {
		window = browser.contexts().flatMap((c) => c.pages())[0];
		if (!window) await new Promise((resolve) => setTimeout(resolve, 250));
	}
	if (!window) throw new Error("No window.");
	await window.waitForSelector("#version:has-text('version')");
	return { child, browser, window, debugPort };
}
async function quit(app: Awaited<ReturnType<typeof launch>>) {
	const exited = new Promise((resolve) => app.child.once("exit", resolve));
	// Closing every window quits the app on Linux, as the person would.
	const cdp = await app.browser.newBrowserCDPSession();
	// No answer comes when the app is gone: not awaited past its exit.
	void cdp.send("Browser.close").catch(() => undefined);
	await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 60_000))]);
	// The AppImage's launcher exits before Electron does: wait until the app
	// is really gone (its debugging port closes), so the next start is not a
	// second instance handing over to it.
	for (let i = 0; i < 120; i++) {
		const up = await fetch(`http://127.0.0.1:${app.debugPort}/json/version`, {
			signal: AbortSignal.timeout(1_000),
		})
			.then(() => true)
			.catch(() => false);
		if (!up) break;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	await new Promise((resolve) => setTimeout(resolve, 2_000));
}

const checks: [string, boolean][] = [];
const check = (label: string, ok: boolean) => {
	checks.push([label, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
try {
	const first = await launch(9341);
	const before = await first.window.innerText("#version");
	check(`runs the installed version (${before})`, !before.includes("0.1.1") && before !== "version none");
	// The first check is 30 s after launch; then the download.
	await first.window.waitForSelector("#events:has-text('update_ready')", { timeout: Number(process.env.HARNESS_UPDATE_WAIT_MS ?? 180_000) });
	check("found the newer version on its feed and downloaded it", requests.includes(`/files/${nextImage}`));
	const stillOld = await first.window.innerText("#version");
	check("still the old version until it quits", stillOld === before);
	console.log("quitting (the update installs now)…");
	await quit(first);
	console.log("starting again…");
	const second = await launch(9342);
	const after = await second.window.innerText("#version");
	check(`the next start is the new version (${after})`, after.includes(nextImage.match(/ytimesy-([^-]+)-/)?.[1] ?? "?"));
	await quit(second);
} catch (error) {
	check(`no error: ${error instanceof Error ? error.message : String(error)}`, false);
	console.log(`feed requests: ${requests.join(" ")}`);
}
server.close();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
