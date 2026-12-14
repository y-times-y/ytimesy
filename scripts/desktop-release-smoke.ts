/**
 * The real-model release smoke: a required step before each desktop release
 * (docs/releases.md). Run on the owner's Mac, never in CI.
 *
 *   node --import tsx scripts/desktop-release-smoke.ts --release desktop-v0.2.0   # the draft's zip
 *   node --import tsx scripts/desktop-release-smoke.ts --app <ytimesy.app | release .zip>
 *   node --import tsx scripts/desktop-release-smoke.ts --build                     # package this checkout
 *     [--login codex|claude] [--model-index 0]
 *
 * It makes a HIDDEN throwaway test copy of the packaged app
 * (packages/desktop/e2e/packaged.ts), never the installed app, with its own
 * profile, HOME, project folder, local stack and database (the journeys'
 * global setup), on ports of its own (never 9333, 3000 or 3100). The model is
 * real, through this Mac's own plan login (a copy of the ChatGPT plan login,
 * or the Claude Code CLI's own login), never an API key, in tiny amounts. It
 * runs one realistic session (packages/desktop/e2e/release-smoke) and prints
 * a pass/fail report; it passes only with zero failure messages and zero
 * failed tool calls. Needs the web build first: YTIMESY_TARGET=cloudflare pnpm build.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { prepareTestCopy } from "../packages/desktop/e2e/packaged.ts";

const REPO = resolve(import.meta.dirname, "..");
const DESKTOP = join(REPO, "packages/desktop");
/** Its own ports: the journeys use 8917 and 19561; a developer's own app 9333, 3000 and 3100. */
const PORTS = { web: 8731, cdp: 19931 };

const { values } = parseArgs({
	options: {
		release: { type: "string" },
		app: { type: "string" },
		build: { type: "boolean", default: false },
		login: { type: "string", default: "codex" },
		"model-index": { type: "string", default: "0" },
		keep: { type: "boolean", default: false },
	},
});

function fail(message: string): never {
	console.error(`release smoke: ${message}`);
	process.exit(2);
}

if (process.platform !== "darwin") fail("runs on a Mac only");
if (!["codex", "claude"].includes(values.login as string))
	fail("--login is codex (the ChatGPT plan) or claude (Claude Code)");
if ([values.release, values.app, values.build].filter(Boolean).length !== 1)
	fail("give exactly one of --release <tag>, --app <path> or --build");
for (const port of [PORTS.web, PORTS.web + 100, PORTS.cdp])
	if ([9333, 3000, 3100].includes(port)) fail(`port ${port} is a developer's`);
// The stack also listens on web + 100 (its edge); another program on any of them fails the run late.
for (const port of [PORTS.web, PORTS.web + 100, PORTS.cdp]) {
	const busy = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], {
		encoding: "utf8",
	}).stdout.trim();
	if (busy) fail(`port ${port} is in use by another program`);
}
if (!existsSync(join(REPO, "dist/server/wrangler.json")))
	fail("build the web app first: YTIMESY_TARGET=cloudflare pnpm build");

const work = mkdtempSync(join(tmpdir(), "ytimesy-release-smoke-"));
const run = (command: string, args: string[], cwd = REPO) =>
	execFileSync(command, args, { cwd, stdio: "inherit" });

let source: string;
if (values.release) {
	const tag = values.release;
	if (!/^desktop-v[0-9A-Za-z.-]+$/.test(tag))
		fail("--release takes a tag like desktop-v0.2.0");
	run("gh", [
		"release",
		"download",
		tag,
		"--pattern",
		"*-mac-universal.zip",
		"--dir",
		join(work, "download"),
	]);
	const zip = readdirSync(join(work, "download")).find((name) =>
		name.endsWith(".zip"),
	);
	if (!zip) fail(`${tag} has no macOS zip`);
	source = join(work, "download", zip);
} else if (values.app) {
	source = resolve(values.app);
	if (source.startsWith("/Applications/"))
		console.log(
			"release smoke: the installed app is only read and copied; the copy runs",
		);
} else {
	run("pnpm", ["build"], DESKTOP);
	run(
		"pnpm",
		["exec", "electron-builder", "--dir", "--publish", "never"],
		DESKTOP,
	);
	const out = readdirSync(join(DESKTOP, "release")).find((name) =>
		name.startsWith("mac"),
	);
	if (!out) fail("electron-builder made no macOS app");
	source = join(DESKTOP, "release", out, "ytimesy.app");
}

const copy = prepareTestCopy({ source, out: join(work, "app") });
console.log(`release smoke: hidden test copy ${copy.executable}`);
const report = join(work, "report.json");
const result = spawnSync(
	"pnpm",
	[
		"vitest",
		"run",
		"-c",
		"packages/desktop/e2e/release-smoke/vitest.config.ts",
	],
	{
		cwd: REPO,
		stdio: "inherit",
		env: {
			...process.env,
			// Never an API key in the app: its plan login only.
			ANTHROPIC_API_KEY: "",
			OPENAI_API_KEY: "",
			E2E_APP: copy.executable,
			E2E_REAL_LOGIN: values.login,
			E2E_SMOKE_MODEL_INDEX: values["model-index"],
			E2E_SMOKE_REPORT: report,
			E2E_WEB_PORT: String(PORTS.web),
			E2E_CDP_PORT: String(PORTS.cdp),
			E2E_ARTIFACTS: join(work, "evidence"),
		},
	},
);

type Report = {
	login: string;
	passed: boolean;
	steps: {
		name: string;
		ok: boolean;
		seconds: number;
		detail: string;
		failures: string[];
	}[];
};
let parsed: Report | null = null;
try {
	parsed = JSON.parse(readFileSync(report, "utf8")) as Report;
} catch {
	// The session never got to its report: the run's own output says why.
}
console.log("\n=== Desktop release smoke ===");
console.log(`app: ${source}`);
console.log(`login: ${values.login} (plan login, no API key)`);
for (const step of parsed?.steps ?? [])
	console.log(
		`${step.ok ? "PASS" : "FAIL"}  ${step.name.padEnd(32)} ${String(step.seconds).padStart(4)} s  ${step.detail}${step.failures.length ? `\n      failures: ${step.failures.join("\n      ")}` : ""}`,
	);
const passed = result.status === 0 && parsed?.passed === true;
console.log(
	passed
		? "RESULT: PASS (zero failure messages, zero failed tool calls)"
		: `RESULT: FAIL${parsed ? "" : " (the session did not finish: see the output above)"}; evidence in ${join(work, "evidence")}`,
);
if (passed && !values.keep) rmSync(work, { recursive: true, force: true });
process.exit(passed ? 0 : 1);
