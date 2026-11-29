/**
 * GitHub and Google sign-in in the browser, end to end in the real desktop
 * app (src/domain/desktop-sign-in.ts), with no account or provider:
 *
 *   xvfb-run -a node --import tsx packages/desktop/harness/sign-in-serve.mts
 *   HARNESS_APP=<packaged app> … runs a packaged build instead of the sources.
 *
 * A local server runs Better Auth (in memory) with the desktop-sign-in plugin
 * and the real start route, and a sign-in page whose "Continue with GitHub"
 * goes to GitHub's authorize URL as the web app's does. The app must catch it,
 * open "the browser" (the default browser xdg-open finds: here a script that
 * hands the URL to this harness), and finish when the browser comes back. The
 * browser is scripted: it signs in by email in place of GitHub's own pages
 * (the only step not run), then follows the real finish redirect to the
 * app's loopback port. Checks: the window lands on the return path signed in
 * as that account, a failed browser sign-in shows the app's message, and
 * screenshots of each step. Exits 0 or 1.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
	desktopSignIn,
	startDesktopSignIn,
} from "../../../src/server/auth/desktop-sign-in.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const PORT = Number(process.env.HARNESS_PORT ?? 5199);
const APP = `http://127.0.0.1:${PORT}`;
const EMAIL = "harness@example.com";
const base = fs.realpathSync(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-sign-in-harness-")),
);
const shots = process.env.HARNESS_SHOTS ?? base;
const opened = path.join(base, "opened.txt");

// ---- the browser: the default browser (as xdg-open finds it) is a script
// that hands the URL to this harness ----------------------------------------
const browserScript = path.join(base, "browser.sh");
fs.writeFileSync(browserScript, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`);
fs.chmodSync(browserScript, 0o755);
fs.mkdirSync(path.join(base, "data", "applications"), { recursive: true });
fs.mkdirSync(path.join(base, "config"), { recursive: true });
fs.writeFileSync(
	path.join(base, "data", "applications", "harness-browser.desktop"),
	`[Desktop Entry]\nType=Application\nName=Harness browser\nExec=${browserScript} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n`,
);
fs.writeFileSync(
	path.join(base, "config", "mimeapps.list"),
	"[Default Applications]\nx-scheme-handler/http=harness-browser.desktop\nx-scheme-handler/https=harness-browser.desktop\n",
);

// ---- the server ---------------------------------------------------------------
const auth = betterAuth({
	database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
	baseURL: APP,
	secret: "harness-secret-with-at-least-32-characters",
	trustedOrigins: [APP],
	emailAndPassword: { enabled: true },
	socialProviders: { github: { clientId: "harness", clientSecret: "harness" } },
	plugins: [desktopSignIn()],
});

const page = (body: string) =>
	`<!doctype html><html><head><meta charset="utf-8"><title>harness</title><style>body{background:#0b0b0c;color:#ededed;font:15px system-ui;display:grid;place-items:center;min-height:100vh;margin:0}button{font:inherit;padding:8px 16px;margin:4px}</style></head><body>${body}</body></html>`;

const githubAuthorize = `https://github.com/login/oauth/authorize?client_id=harness&redirect_uri=${encodeURIComponent(`${APP}/api/auth/callback/github`)}&response_type=code&state=harness`;

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", APP);
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	const request = new Request(url, {
		method: req.method,
		headers: req.headers as Record<string, string>,
		...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
	});
	let response: Response;
	if (url.pathname === "/auth/sign-in")
		response = new Response(
			page(
				`<main><h1>Sign in</h1><button id="github">Continue with GitHub</button></main><script>document.getElementById("github").onclick=()=>{location.href=${JSON.stringify(githubAuthorize)}}</script>`,
			),
			{ headers: { "content-type": "text/html" } },
		);
	else if (url.pathname === "/api/desktop/sign-in")
		response = await startDesktopSignIn(request, APP, (input) =>
			auth.api.signInSocial(input),
		);
	else if (url.pathname.startsWith("/api/auth/"))
		response = await auth.handler(request);
	else
		response = new Response(
			page(
				`<main><p id="who">…</p><script>fetch("/api/auth/get-session").then(r=>r.json()).then(s=>{document.getElementById("who").textContent=s&&s.user?"Signed in as "+s.user.email:"Signed out"})</script></main>`,
			),
			{ headers: { "content-type": "text/html" } },
		);
	const headers: Record<string, string | string[]> = {};
	response.headers.forEach((value, key) => {
		if (key !== "set-cookie") headers[key] = value;
	});
	const cookies = response.headers.getSetCookie();
	if (cookies.length) headers["set-cookie"] = cookies;
	res.writeHead(response.status, headers);
	res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));

// ---- the scripted browser -------------------------------------------------------
const jar = new Map<string, string>();
async function browse(target: string, init: RequestInit = {}) {
	const response = await fetch(target, {
		...init,
		redirect: "manual",
		headers: {
			...(init.headers as Record<string, string>),
			cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
		},
	});
	for (const cookie of response.headers.getSetCookie()) {
		const [pair] = cookie.split(";");
		const [name, ...value] = (pair ?? "").split("=");
		if (name) jar.set(name, value.join("="));
	}
	return response;
}
async function nextOpened(count: number) {
	for (let i = 0; i < 80; i++) {
		const lines = fs.existsSync(opened)
			? fs.readFileSync(opened, "utf8").trim().split("\n").filter(Boolean)
			: [];
		if (lines.length >= count) return lines[count - 1] as string;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error("The app never opened the browser.");
}

// ---- the app ----------------------------------------------------------------------
const playwright = await import("playwright-core");
const env = {
	...process.env,
	BROWSER: browserScript,
	// No desktop environment: xdg-open asks the default handler (above).
	XDG_CURRENT_DESKTOP: "",
	DE: "",
	XDG_CONFIG_HOME: path.join(base, "config"),
	XDG_DATA_HOME: path.join(base, "data"),
	XDG_DATA_DIRS: path.join(base, "data"),
	YTIMESY_DISABLE_UPDATES: "1",
} as Record<string, string>;
let close: () => Promise<void>;
let window: import("playwright-core").Page;
if (process.env.HARNESS_APP) {
	const { spawn } = await import("node:child_process");
	const child = spawn(
		process.env.HARNESS_APP,
		[`--app-url=${APP}/auth/sign-in`, "--remote-debugging-port=9334", "--no-sandbox"],
		{ env, stdio: "ignore" },
	);
	let browser: import("playwright-core").Browser | null = null;
	for (let i = 0; i < 60 && !browser; i++) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		browser = await playwright.chromium
			.connectOverCDP("http://127.0.0.1:9334")
			.catch(() => null);
	}
	if (!browser) throw new Error("The packaged app did not start.");
	let found: import("playwright-core").Page | undefined;
	for (let i = 0; i < 40 && !found; i++) {
		found = browser.contexts().flatMap((c) => c.pages())[0];
		if (!found) await new Promise((resolve) => setTimeout(resolve, 250));
	}
	if (!found) throw new Error("The packaged app opened no window.");
	window = found;
	close = async () => {
		child.kill();
	};
} else {
	const app = await playwright._electron.launch({
		executablePath: path.join(desktop, "node_modules", "electron", "dist", "electron"),
		args: [desktop, `--app-url=${APP}`, "--no-sandbox"],
		env,
		timeout: 60_000,
	});
	window = await app.firstWindow();
	close = () => app.close();
}

const checks: [string, boolean][] = [];
const check = (label: string, ok: boolean) => {
	checks.push([label, ok]);
	console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
try {
	await window.goto(`${APP}/auth/sign-in?redirectTo=%2Fprojects%2Fp1`);
	await window.click("#github");
	// The window waits; the browser has the start link.
	await window.waitForSelector("text=Continue in your browser", { timeout: 15_000 });
	await window.screenshot({ path: path.join(shots, "sign-in-wait.png") });
	const start = new URL(await nextOpened(1));
	check("the browser opened the app's start link", start.pathname === "/api/desktop/sign-in");
	check("GitHub's own page never loaded in the window", !window.url().includes("github.com"));
	// The browser: signed in (in place of GitHub's pages), then the real start and finish.
	await browse(`${APP}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: APP },
		body: JSON.stringify({ email: EMAIL, password: "harness password 1", name: "Harness" }),
	});
	const started = await browse(start.toString());
	check(
		"start sent the browser to GitHub",
		new URL(started.headers.get("location") ?? "x:").host === "github.com",
	);
	const finished = await browse(`${APP}/api/auth/desktop/finish`);
	const loopback = finished.headers.get("location") ?? "";
	check("finish sent the browser to the app on 127.0.0.1", loopback.startsWith("http://127.0.0.1:"));
	const handed = await fetch(loopback);
	check("the app answered the browser", (await handed.text()).includes("You're signed in"));
	await window.waitForSelector(`text=Signed in as ${EMAIL}`, { timeout: 15_000 });
	check("the window is signed in, on the return path", new URL(window.url()).pathname === "/projects/p1");
	await window.screenshot({ path: path.join(shots, "sign-in-done.png") });

	// A browser sign-in that failed: the window says so.
	await window.goto(`${APP}/auth/sign-in`);
	await window.click("#github");
	await window.waitForSelector("text=Continue in your browser");
	const second = await nextOpened(2);
	await browse(second);
	const failed = await browse(`${APP}/api/auth/desktop/finish?failed=1`);
	await fetch(failed.headers.get("location") ?? "");
	await window.waitForSelector("text=Sign-in didn't finish", { timeout: 15_000 });
	check("a failed browser sign-in shows the app's message", true);
	await window.screenshot({ path: path.join(shots, "sign-in-failed.png") });
} catch (error) {
	check(`no error: ${error instanceof Error ? error.message : String(error)}`, false);
	await window.screenshot({ path: path.join(shots, "sign-in-error.png") }).catch(() => undefined);
}
console.log(`screenshots: ${shots}`);
await close();
server.close();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
