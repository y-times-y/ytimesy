/**
 * Once per journey run: the local stack (the production web build in
 * `wrangler dev --local`, a throwaway Postgres database, the edge's device API,
 * the DeviceHub, and a signed-in person with a repository project and two
 * threads in the cloud: scripts/ademark/stack.ts --local-only --hub) and one
 * profile of the hidden development app paired with it. Every journey starts from a copy of that profile.
 *
 * Everything lives under one temporary folder and the stack's own database
 * (`ademark_<port>`); the teardown stops every process it started, drops the
 * database and deletes the folder (E2E_KEEP=1 keeps the folder for a look).
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import type { TestProject } from "vitest/node";
import {
	APP_DIR,
	E2E_CDP_BASE,
	E2E_WEB_PORT,
	type E2eContext,
	ELECTRON,
	PACKAGED_APP,
	pairBaseProfile,
	REPO,
} from "./harness";
import { isTestCopy } from "./packaged";

declare module "vitest" {
	export interface ProvidedContext {
		e2e: E2eContext;
	}
}

let stack: ChildProcess | undefined;
let root = "";
let databaseUrl = "";

function preflight() {
	const missing = [
		[
			join(REPO, "dist/server/wrangler.json"),
			"YTIMESY_TARGET=cloudflare pnpm build",
		],
		...(PACKAGED_APP
			? [
					[
						PACKAGED_APP,
						"node --import tsx packages/desktop/e2e/packaged.ts <ytimesy.app | release .zip> --out <dir>",
					],
				]
			: [
					[
						join(APP_DIR, "dist/main.cjs"),
						"(cd packages/desktop && pnpm build)",
					],
					[ELECTRON, "(cd packages/desktop && pnpm install --frozen-lockfile)"],
				]),
	].filter(([file]) => !existsSync(file as string));
	if (missing.length)
		throw new Error(
			`The journeys need built sources first:\n${missing.map(([file, how]) => `  ${file}: run ${how}`).join("\n")}`,
		);
	// An unmarked packaged app keeps its hooks closed: its window would show and
	// its native dialogs would wait for a person.
	if (PACKAGED_APP && !isTestCopy(PACKAGED_APP))
		throw new Error(
			`E2E_APP=${PACKAGED_APP} is not a test copy: make one with packages/desktop/e2e/packaged.ts`,
		);
	console.log(
		`[e2e] app: ${PACKAGED_APP ? `packaged test copy ${PACKAGED_APP}` : "development Electron on the sources"}`,
	);
}

async function startStack(out: string) {
	const started = Date.now();
	const child = spawn(
		process.execPath,
		[
			"--import",
			"tsx",
			"scripts/ademark/stack.ts",
			"--out",
			out,
			"--port",
			String(E2E_WEB_PORT),
			// A signed-in person who already has a repository project in the cloud (two
			// short threads), as the people who found these bugs do.
			"--threads",
			"2",
			"--long",
			"14",
			"--local-only",
			"--hub",
			// "Make the app your own" is on for the signed-in person only; the
			// second user has it off (customization-off.e2e.ts).
			"--second-user",
			"--customization",
			"first-user",
		],
		{
			cwd: REPO,
			// Its own process group: the teardown stops wrangler and workerd with it.
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, TMPDIR: join(root, "tmp") },
		},
	);
	let log = "";
	child.stdout?.on("data", (chunk) => {
		log += chunk;
	});
	child.stderr?.on("data", (chunk) => {
		log += chunk;
	});
	for (;;) {
		if (log.includes("READY ")) break;
		if (child.exitCode !== null)
			throw new Error(
				`The stack stopped before it was ready:\n${log.slice(-4000)}`,
			);
		if (Date.now() - started > 240_000) {
			stopGroup(child);
			throw new Error(
				`The stack was not ready in 4 minutes:\n${log.slice(-4000)}`,
			);
		}
		await delay(250);
	}
	console.log(
		`[e2e] stack ready in ${((Date.now() - started) / 1000).toFixed(1)} s`,
	);
	return child;
}

function stopGroup(child: ChildProcess) {
	if (!child.pid) return;
	for (const signal of ["SIGTERM", "SIGKILL"] as const) {
		try {
			process.kill(-child.pid, signal);
		} catch {
			// already gone
		}
	}
}

async function dropDatabase(url: string) {
	if (!url) return;
	const name = new URL(url).pathname.slice(1);
	if (!/^ademark_\d+$/.test(name)) return;
	const admin = new URL(url);
	admin.pathname = "/postgres";
	const client = new pg.Client({ connectionString: admin.toString() });
	client.on("error", () => undefined);
	try {
		await client.connect();
		await client.query(`drop database if exists ${name} with (force)`);
	} catch (error) {
		console.error(
			`[e2e] could not drop ${name}: ${String(error).slice(0, 200)}`,
		);
	} finally {
		await client.end().catch(() => undefined);
	}
}

export default async function setup(project: TestProject) {
	preflight();
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "ytimesy-e2e-")));
	mkdirSync(join(root, "tmp"), { recursive: true });
	const out = join(root, "stack");
	try {
		stack = await startStack(out);
		const info = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
			origin: string;
			cookie: string;
			cookie2: string;
			databaseUrl: string;
		};
		databaseUrl = info.databaseUrl;
		const context: E2eContext = {
			root,
			origin: info.origin,
			cookie: info.cookie,
			cookie2: info.cookie2,
			databaseUrl: info.databaseUrl,
			baseProfile: join(root, "base-profile"),
			cdpPort: E2E_CDP_BASE,
		};
		const pairStarted = Date.now();
		await pairBaseProfile(context, context.baseProfile, context.cookie);
		console.log(
			`[e2e] app paired in ${((Date.now() - pairStarted) / 1000).toFixed(1)} s`,
		);
		project.provide("e2e", context);
	} catch (error) {
		await teardown();
		throw error;
	}
	return teardown;
}

async function teardown() {
	if (stack) stopGroup(stack);
	await delay(500);
	await dropDatabase(databaseUrl);
	// The stack writes its Worker config beside the web build.
	rmSync(join(REPO, `dist/server/wrangler.ademark-${E2E_WEB_PORT}.json`), {
		force: true,
	});
	if (root && process.env.E2E_KEEP !== "1")
		rmSync(root, { recursive: true, force: true });
	else if (root) console.log(`[e2e] kept ${root}`);
}
