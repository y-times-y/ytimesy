/**
 * Real macOS updates, timed: signed builds, the app's own updater and the
 * system's own installer (docs/desktop-update-rehearsal.md). For a throwaway Mac
 * only (the Desktop workflow's `rehearse`): the installer's folder and its
 * launchd job are named by the app's bundle id, so on a Mac with ytimesy
 * installed a rehearsal would meet that app's own updates. It refuses there.
 *
 *   REHEARSAL_OLDER=<folder> REHEARSAL_CURRENT=<folder> REHEARSAL_NEXT=<folder> \
 *     node --import tsx packages/desktop/smoke/mac-update.mts
 *
 * Each folder is a release's files: latest-mac.yml and the zips it names.
 * OLDER and CURRENT are published universal releases, NEXT the two-build one.
 *
 *   baseline   OLDER to CURRENT (universal to universal: today's feel)
 *   move       CURRENT to NEXT (what every installed app does)
 *   rosetta    the same from an app running translated (Apple silicon only)
 *   next       NEXT to NEXT under a newer version number (every later update)
 *   rollback   NEXT back to CURRENT
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const need = (name: string) => {
	const folder = path.resolve(process.env[name] ?? "/nowhere");
	if (!fs.existsSync(path.join(folder, "latest-mac.yml")))
		throw new Error(`${name}: a folder with latest-mac.yml and its zips.`);
	return folder;
};
const home = os.homedir();
const caches = path.join(home, "Library/Caches");
const shipIt = path.join(caches, "com.ytimesy.desktop.ShipIt");
for (const own of [
	"/Applications/ytimesy.app",
	path.join(home, "Applications/ytimesy.app"),
	path.join(home, "Library/Application Support/ytimesy"),
	shipIt,
])
	if (fs.existsSync(own))
		throw new Error(`This Mac has its own ytimesy (${own}): not here.`);

const older = need("REHEARSAL_OLDER");
const current = need("REHEARSAL_CURRENT");
const next = need("REHEARSAL_NEXT");
const cpu = execFileSync("uname", ["-a"], { encoding: "utf8" }).includes("ARM")
	? "arm64"
	: "x64";
const base = fs.realpathSync(fs.mkdtempSync(path.join(home, "rehearsal-")));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const problems: string[] = [];
const rows: string[][] = [];
const check = (label: string, ok: boolean) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
	if (!ok) problems.push(label);
};
async function until<T>(
	what: string,
	ms: number,
	probe: () => T | null | undefined | false | Promise<T | null | undefined | false>,
): Promise<T> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const value = await probe();
		if (value) return value;
		await sleep(25);
	}
	throw new Error(`Timed out: ${what}`);
}

/** Every ytimesy window on screen, as it comes and goes (times and process ids only). */
const watcher = path.join(base, "windows.js");
fs.writeFileSync(
	watcher,
	`ObjC.import('CoreGraphics'); ObjC.import('Foundation');
function run() {
	let last = '';
	while (true) {
		const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))) || [];
		const pids = [...new Set(list.filter((w) => w.kCGWindowOwnerName === 'ytimesy' && w.kCGWindowLayer === 0).map((w) => w.kCGWindowOwnerPID))].sort().join(',');
		if (pids !== last) { console.log(Date.now() + ' ' + pids); last = pids; }
		delay(0.03);
	}
}`,
);
const windows: { at: number; pids: number[] }[] = [];
const watch = spawn("osascript", ["-l", "JavaScript", watcher]);
let partial = "";
watch.stderr.on("data", (chunk) => {
	const lines = (partial + chunk).split("\n");
	partial = lines.pop() ?? "";
	for (const line of lines) {
		const [at, pids = ""] = line.split(" ");
		if (Number(at))
			windows.push({
				at: Number(at),
				pids: pids.split(",").filter(Boolean).map(Number),
			});
	}
});

let feed: { folder: string; version: string } = { folder: older, version: "" };
const served: string[] = [];
const server = http.createServer((request, response) => {
	const name = path.basename(new URL(request.url ?? "/", "http://x").pathname);
	const file = path.join(feed.folder, name);
	if (name === "latest-mac.yml")
		return response.end(
			fs
				.readFileSync(file, "utf8")
				.replace(/^version: .*$/m, `version: ${feed.version}`)
				.replace(
					/^(\s*-?\s*url: |path: )(?:\S*\/)?(\S+)$/gm,
					`$1http://localhost:${port}/files/$2`,
				),
		);
	if (request.url?.startsWith("/files/")) {
		if (!fs.existsSync(file)) {
			response.writeHead(404);
			return response.end();
		}
		if (name.endsWith(".zip")) served.push(name);
		response.writeHead(200, { "content-length": fs.statSync(file).size });
		return fs.createReadStream(file).pipe(response);
	}
	response.setHeader("content-type", "text/html");
	response.end("<!doctype html><title>rehearsal</title><h1>rehearsal</h1>");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;

const zipOf = (folder: string, build: string) => {
	const name = fs
		.readdirSync(folder)
		.find((file) => file.endsWith(`-mac-${build}.zip`));
	if (!name) throw new Error(`No ${build} zip in ${folder}`);
	return path.join(folder, name);
};
const running = (app: string) =>
	execFileSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" })
		.split("\n")
		.filter((line) => line.trim().endsWith(`${app}/Contents/MacOS/ytimesy`))
		.map((line) => Number(line.trim().split(" ")[0]));
const log = () => {
	try {
		return fs.readFileSync(path.join(shipIt, "ShipIt_stderr.log"), "utf8");
	} catch {
		return "";
	}
};
/** The installer's own times (its log), after `from`. */
const installer = (words: string, from: number) => {
	for (const line of log().split("\n")) {
		if (!line.includes(words)) continue;
		const at = Date.parse(line.slice(0, 23).replace(" ", "T"));
		if (at >= from) return at;
	}
	return null;
};

const playwright = await import("playwright-core");
type Bridge = {
	updates: {
		state(): Promise<{ kind: string; version?: string }>;
		check(): void;
		install(): void;
	};
};
type Win = { ytimesyDesktop: Bridge };

async function rehearse(input: {
	name: string;
	from: string;
	to: string;
	/** The version the feed says (the app takes any that differs from its own). */
	version: string;
	rosetta?: boolean;
	expect: string;
	debugPort: number;
}) {
	console.log(`\n== ${input.name}`);
	fs.rmSync(path.join(caches, "ytimesy-desktop-updater"), { recursive: true, force: true });
	fs.rmSync(path.join(shipIt, "ShipItState.plist"), { force: true });
	const folder = path.join(base, input.name);
	const app = path.join(folder, "ytimesy.app");
	fs.mkdirSync(folder, { recursive: true });
	execFileSync("ditto", ["-xk", input.from, folder]);
	feed = { folder: input.to, version: input.version };
	served.length = 0;
	const binary = path.join(app, "Contents/MacOS/ytimesy");
	const args = [
		`--app-url=http://localhost:${port}`,
		`--user-data-dir=${path.join(folder, "profile")}`,
		`--remote-debugging-port=${input.debugPort}`,
		"--use-mock-keychain",
	];
	const child: ChildProcess = spawn(
		input.rosetta ? "/usr/bin/arch" : binary,
		input.rosetta ? ["-x86_64", binary, ...args] : args,
		{
			env: { ...process.env, YTIMESY_UPDATE_URL: `http://localhost:${port}` },
			stdio: "ignore",
		},
	);
	let exitedAt = 0;
	child.once("exit", () => {
		exitedAt = Date.now();
	});
	try {
		const browser = await until("the app's page", input.rosetta ? 300_000 : 90_000, () =>
			playwright.chromium
				.connectOverCDP(`http://127.0.0.1:${input.debugPort}`)
				.catch(() => null),
		);
		const page = await until("the app's own page", 60_000, () =>
			browser
				.contexts()
				.flatMap((context) => context.pages())
				.find((candidate) => candidate.url().includes(`localhost:${port}`)),
		);
		const oldPid = running(app)[0];
		await page.evaluate(() => (window as unknown as Win).ytimesyDesktop.updates.check());
		const state = () =>
			page.evaluate(() => (window as unknown as Win).ytimesyDesktop.updates.state());
		await until("ready", 300_000, async () => (await state()).kind === "ready");
		// Squirrel writes this once it has unpacked and checked the update.
		const staged = path.join(shipIt, "ShipItState.plist");
		const stagedAtReady = fs.existsSync(staged);
		const readyAt = Date.now();
		await until("staged", 300_000, () => fs.existsSync(staged));
		const stagingAfterReady = stagedAtReady ? 0 : Date.now() - readyAt;
		// A person clicks some time later: the installer's own time, not the staging.
		await sleep(5_000);
		const clicked = Date.now();
		await page
			.evaluate(() => (window as unknown as Win).ytimesyDesktop.updates.install())
			.catch(() => undefined);
		const newPid = await until("the new process", 120_000, () =>
			exitedAt ? running(app).find((pid) => pid !== oldPid) : null,
		);
		const processAt = Date.now();
		const shown = await until("the new window", 60_000, () =>
			windows.find((entry) => entry.at > clicked && entry.pids.includes(newPid)),
		);
		const gone = windows.find((entry) => entry.at > clicked && !entry.pids.length);
		const archs = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim();
		const version = execFileSync(
			"plutil",
			["-extract", "CFBundleShortVersionString", "raw", path.join(app, "Contents/Info.plist")],
			{ encoding: "utf8" },
		).trim();
		execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
		check(`${input.name}: took ${served.join(", ")}`, served.length > 0 && served.every((name) => name.endsWith(`-mac-${input.expect}.zip`)));
		const wanted = { arm64: "arm64", x64: "x86_64", universal: "x86_64 arm64" }[input.expect];
		check(`${input.name}: now ${version}, ${archs}`, archs === wanted);
		const since = (at: number | null | undefined) =>
			at ? ((at - clicked) / 1000).toFixed(2) : "?";
		const row = [
			input.name,
			stagedAtReady ? "yes" : `no (${(stagingAfterReady / 1000).toFixed(1)} s later)`,
			since(gone?.at),
			since(exitedAt),
			since(installer("Beginning installation", clicked - 1000)),
			since(installer("Installation completed", clicked)),
			since(processAt),
			since(shown.at),
			`${archs}, ${execFileSync("du", ["-sm", app], { encoding: "utf8" }).split("\t")[0]} MB`,
		];
		rows.push(row);
		console.log(row.join(" | "));
		// Where the installer's own time went.
		for (const line of log().split("\n")) {
			const at = Date.parse(line.slice(0, 23).replace(" ", "T"));
			if (at >= clicked - 1000) console.log(`   +${since(at)} s ${line.slice(24, 220)}`);
		}
		return { stagedAtReady };
	} catch (error) {
		check(`${input.name}: ${error instanceof Error ? error.message : String(error)}`, false);
		console.log(log().split("\n").slice(-25).join("\n"));
		return null;
	} finally {
		for (const pid of running(app)) process.kill(pid, "SIGKILL");
		await sleep(2_000);
		fs.rmSync(folder, { recursive: true, force: true });
	}
}

const newBuild = zipOf(next, cpu);
const versionOf = (folder: string) =>
	/^version: (\S+)/m.exec(fs.readFileSync(path.join(folder, "latest-mac.yml"), "utf8"))?.[1] ?? "";
const plan = [
	{ name: "baseline", from: zipOf(older, "universal"), to: current, version: versionOf(current), expect: "universal" },
	{ name: "move", from: zipOf(current, "universal"), to: next, version: versionOf(next), expect: cpu },
	...(cpu === "arm64"
		? [{ name: "rosetta", from: zipOf(current, "universal"), to: next, version: versionOf(next), expect: "arm64", rosetta: true }]
		: []),
	{ name: "next", from: newBuild, to: next, version: "99.0.0", expect: cpu },
	{ name: "next-again", from: newBuild, to: next, version: "99.0.1", expect: cpu },
	{ name: "rollback", from: newBuild, to: current, version: versionOf(current), expect: "universal" },
];
let debugPort = 9460;
for (const step of plan) {
	const done = await rehearse({ ...step, debugPort: debugPort++ });
	if (done && step.from === newBuild)
		check(`${step.name}: the restart was offered only once the update was staged`, done.stagedAtReady);
}
const head = ["update", "staged when offered", "window gone", "app quit", "installer starts", "installed", "new process", "new window", "now installed"];
const table = [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
const text = `### Real updates on ${cpu} (seconds after the click)\n\n${table}\n`;
console.log(`\n${text}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
watch.kill();
server.close();
fs.rmSync(base, { recursive: true, force: true });
process.exit(problems.length ? 1 : 0);
