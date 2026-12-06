// The PACKAGED app, started in the background and hidden (`open -g -j -n`: no
// activation, app hidden), then moved off screen and minimised over CDP. For
// local-first OFF stacks only (the packaged app ignores every dev hook, so a
// store would draw its native recovery-key box). Page access only; never the screen.
//
//   node --import tsx scripts/ademark/packaged-hidden.ts --out <dir> [--runs 3] [--idle 30]
//
// Reports spawn-to-first-accepted-key (cold: caches deleted; relaunch) and idle
// CPU of the process tree with the window minimised.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	Cdp,
	clearAppCaches,
	copyProfile,
	cpuSeconds,
	footprint,
	now,
	ownPorts,
	pageTarget,
	stats,
} from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19700" },
		runs: { type: "string", default: "3" },
		idle: { type: "string", default: "30" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	threads: string[];
};
const appBundle = resolve(
	import.meta.dirname,
	"../../packages/desktop/release/mac-arm64/ytimesy.app",
);
const profile = join(out, "profile-packaged-hidden");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

function pidOnPort(port: number) {
	try {
		const text = execFileSync(
			"lsof",
			["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
		return Number(text.match(/p(\d+)/)?.[1]);
	} catch {
		return NaN;
	}
}

async function run(port: number, cold: boolean) {
	copyProfile(join(out, "profile-base"), profile);
	if (cold) clearAppCaches(profile);
	if (Number.isFinite(pidOnPort(port)))
		throw new Error(`port ${port} is already in use`);
	const t0 = now();
	execFileSync("open", [
		"-g",
		"-j",
		"-n",
		"--env",
		`HOME=${join(out, "home")}`,
		"--env",
		`YTIMESY_LOCAL_MODEL_BASE_URL=${stack.modelUrl}`,
		appBundle,
		"--args",
		`--app-url=${stack.origin}`,
		`--user-data-dir=${profile}`,
		`--remote-debugging-port=${port}`,
		"--use-mock-keychain",
	]);
	// The debug port is ours (it was free a moment ago): register its listener as ours.
	let pid = pidOnPort(port);
	while (!Number.isFinite(pid)) {
		await delay(5);
		pid = pidOnPort(port);
	}
	ownPorts.set(port, pid);
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	// Out of sight at once: off screen, small, minimised. Never shown or focused by us.
	try {
		const { windowId } = (await c.send("Browser.getWindowForTarget")) as {
			windowId: number;
		};
		await c.send("Browser.setWindowBounds", {
			windowId,
			bounds: { left: -30000, top: -30000, width: 400, height: 300 },
		});
		await c.send("Browser.setWindowBounds", {
			windowId,
			bounds: { windowState: "minimized" },
		});
	} catch {
		// the window may not exist yet
	}
	// First keystroke the composer accepts.
	const deadline = Date.now() + 60_000;
	let accepted = NaN;
	while (Date.now() < deadline) {
		const ok = await c
			.eval<boolean>(
				`(() => { const t = ${COMPOSER}; return Boolean(t); })()`,
				false,
			)
			.catch(() => false);
		if (ok) {
			accepted = (now() - t0) / 1000;
			break;
		}
		await delay(20);
	}
	return { c, pid, seconds: accepted };
}

const cold: number[] = [];
const relaunch: number[] = [];
const idle: number[] = [];
const rest: number[] = [];
const runs = Number(values.runs);
let port = Number(values.port);
for (let i = 0; i < runs; i++) {
	const a = await run(port++, true);
	cold.push(a.seconds);
	process.kill(a.pid, "SIGTERM");
	await delay(1500);
	const b = await run(port++, false);
	relaunch.push(b.seconds);
	for (const id of stack.threads.slice(0, 5)) {
		await b.c.send("Page.navigate", { url: `${stack.origin}/thread/${id}` });
		await delay(1500);
	}
	await delay(12_000);
	rest.push(footprint(b.pid).total);
	const s = Number(values.idle);
	const c0 = cpuSeconds(b.pid);
	const w0 = now();
	await delay(s * 1000);
	idle.push(((cpuSeconds(b.pid) - c0) / ((now() - w0) / 1000)) * 100);
	b.c.close();
	process.kill(b.pid, "SIGTERM");
	await delay(1500);
}
console.log(
	JSON.stringify({
		method:
			"packaged app via open -g -j -n, window minimised off screen over CDP",
		cold_start_s: { runs: cold, ...stats(cold) },
		relaunch_s: { runs: relaunch, ...stats(relaunch) },
		idle_cpu_pct: { runs: idle, ...stats(idle) },
		at_rest_mb: { runs: rest, ...stats(rest) },
	}),
);
