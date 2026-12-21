// Second end-to-end pass, item 2: the PACKAGED, signed app, run with the real HOME, sends a chat in a
// project folder under ~/Documents (a throwaway folder made here and removed at the end).
// macOS asks the person before an app reads ~/Documents; with nobody to answer, a read waits.
// Records what the app does within 90 s: the chat's state, the page text, the folder-access message,
// and the OS's own TCC decision for the app (unified log).
//
//   ADEMARK_APP=<.../ytimesy.app/Contents/MacOS/ytimesy> node --import tsx \
//     scripts/ademark/e2e2/packaged-folder.ts --out <stack out> [--port 49400]
// Needs a stack with the local-first flag OFF (the packaged app ignores the dev auto-confirm hooks).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, launch, pageTarget } from "../lib";
import {
	attachPort,
	COMPOSER,
	chooseLocal,
	newChat,
	sendText,
	waitFor,
} from "./drive";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49400" },
		// Start the app through LaunchServices (open -n -a): the app is then its own "responsible process" for the
		// macOS privacy check, instead of inheriting this terminal's access to ~/Documents.
		"via-open": { type: "boolean", default: false },
	},
});
const out = resolve(values.out as string);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const stamp = Math.random().toString(36).slice(2, 8);
const root = join(homedir(), "Documents", `e2e2-throwaway-${stamp}`);
const repo = join(root, "app");
const work = join(out, "packaged");
const results: Record<string, unknown> = { folder: repo };
const started = new Date();

try {
	mkdirSync(repo, { recursive: true });
	// Setup: pair and key the app, with the fixture folder as its one project folder.
	const setup = spawnSync(
		"node",
		[
			"--import",
			"tsx",
			join(import.meta.dirname, "setup-app.ts"),
			"--out",
			out,
			"--work",
			work,
			"--port",
			String(port),
			"--local-first",
			"",
			"--repo-dir",
			repo,
			"--real-home",
		],
		{ encoding: "utf8", env: process.env, timeout: 240_000 },
	);
	results.setup =
		setup.stdout.trim().split("\n").slice(-1)[0] ?? setup.stderr.slice(-300);

	// The run: the packaged app, real HOME (the folder is under the real ~/Documents).
	let app: { kill(): void };
	let c: Cdp;
	if (values["via-open"]) {
		const bundle = (process.env.ADEMARK_APP as string).replace(
			/\/Contents\/MacOS\/.*$/,
			"",
		);
		execFileSync("open", [
			"-n",
			"-a",
			bundle,
			"--env",
			`YTIMESY_LOCAL_MODEL_BASE_URL=${stack.modelUrl}`,
			"--args",
			`--app-url=${stack.origin}`,
			`--user-data-dir=${join(work, "profile")}`,
			`--remote-debugging-port=${port}`,
			"--use-mock-keychain",
		]);
		let page: { webSocketDebuggerUrl: string } | undefined;
		for (let i = 0; i < 120 && !page; i++) {
			const list = await fetch(`http://127.0.0.1:${port}/json`)
				.then(
					(r) =>
						r.json() as Promise<
							{ type: string; webSocketDebuggerUrl: string }[]
						>,
				)
				.catch(() => []);
			page = list.find((x) => x.type === "page");
			if (!page) await delay(500);
		}
		if (!page)
			throw new Error("the app opened through LaunchServices never listened");
		c = await attachPort(port);
		app = {
			kill() {
				const pid = execFileSync(
					"lsof",
					["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
					{ encoding: "utf8" },
				).split("\n")[0];
				if (pid) process.kill(Number(pid), "SIGKILL");
			},
		};
	} else {
		app = launch({
			profile: join(work, "profile"),
			origin: stack.origin,
			port,
			home: homedir(),
			modelUrl: stack.modelUrl,
		});
		const target = await pageTarget(port, 90_000);
		c = await Cdp.connect(target.webSocketDebuggerUrl);
	}
	await waitFor(c, COMPOSER, 60_000);
	await delay(3000);
	await newChat(c);
	await chooseLocal(c);
	const sentAt = Date.now();
	results.sent = await sendText(c, "e2e2 packaged folder message");
	// Watch for 90 s: what the chat does.
	const seen: { t: number; state: string; alert: string }[] = [];
	for (let i = 0; i < 45; i++) {
		const state = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => JSON.stringify((r.chats||[]).map(x => [x.state, x.title])))`,
			)
			.catch((e) => String(e));
		const alert = await c
			.eval<string>(
				`JSON.stringify([...document.querySelectorAll('[role=alert],[role=status],[data-sonner-toast]')].map(e => e.textContent.slice(0, 240)))`,
			)
			.catch(() => "");
		seen.push({ t: Math.round((Date.now() - sentAt) / 1000), state, alert });
		if (state.includes('"idle"') && i > 2) break;
		await delay(2000);
	}
	results.timeline = seen.filter(
		(s, i) =>
			i === 0 ||
			s.state !== seen[i - 1]?.state ||
			s.alert !== seen[i - 1]?.alert,
	);
	results.answered = await c
		.eval<boolean>(`document.body.innerText.includes('Hello there, friend.')`)
		.catch(() => false);
	results.pageTail = (
		await c.eval<string>(`document.body.innerText`).catch(() => "")
	).slice(-600);
	const tcc = spawnSync(
		"log",
		[
			"show",
			"--start",
			started.toISOString().replace("T", " ").slice(0, 19),
			"--predicate",
			'subsystem == "com.apple.TCC" AND (eventMessage CONTAINS "ytimesy" OR eventMessage CONTAINS "com.ytimesy")',
			"--style",
			"compact",
		],
		{ encoding: "utf8", timeout: 60_000 },
	);
	results.tccLog = tcc.stdout
		.split("\n")
		.filter((l) =>
			/Documents|kTCCServiceSystemPolicyDocumentsFolder|ytimesy/.test(l),
		)
		.slice(0, 12);
	c.close();
	app.kill();
} catch (error) {
	results.error = String(error);
} finally {
	rmSync(root, { recursive: true, force: true });
	results.folderRemoved = !execFileSync("ls", [join(homedir(), "Documents")], {
		encoding: "utf8",
	}).includes(`e2e2-throwaway-${stamp}`);
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(
	join(out, "packaged-folder-results.json"),
	JSON.stringify(results, null, 2),
);
process.exit(0);
