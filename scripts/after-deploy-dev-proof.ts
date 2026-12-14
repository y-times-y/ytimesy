/**
 * Proves the after-deploy check's rollback on the development Cloudflare
 * account, with a throwaway canary Worker (docs/after-deploy-check.md):
 *
 *   1. deploy a good canary (build good-*, secret CANARY_SECRET=one);
 *   2. record the rollback point (after-deploy-check.ts capture);
 *   3. deploy a broken canary (build bad-*, a changed secret, its test session answers 500);
 *   4. show that an unforced rollback is refused for the changed secret (Cloudflare 10220),
 *      the failure that made a full deploy's rollback unreliable;
 *   5. run after-deploy-check.ts check against it: the failure is confirmed, the
 *      Worker is rolled back (forced), and the check verifies the good build serves;
 *   6. delete the canary.
 *
 *   node --import tsx scripts/after-deploy-dev-proof.ts
 *
 * Needs a wrangler login on the development account. Touches nothing else:
 * no production Worker, no shared development Worker, no model turn.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const NAME = "ytimesy-deploy-check-canary";
const dir = mkdtempSync(join(tmpdir(), "after-deploy-proof-"));
const log = (line: string) => console.log(`[proof] ${line}`);

function wrangler(args: string[]) {
	return execFileSync("pnpm", ["exec", "wrangler", ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function loginToken() {
	const files = [
		join(homedir(), ".wrangler/config/default.toml"),
		join(homedir(), "Library/Preferences/.wrangler/config/default.toml"),
	].flatMap((file) => {
		try {
			return [{ file, at: statSync(file).mtimeMs }];
		} catch {
			return [];
		}
	});
	const newest = files.sort((a, b) => b.at - a.at)[0]?.file;
	const token = newest
		? /oauth_token\s*=\s*"([^"]+)"/.exec(readFileSync(newest, "utf8"))?.[1]
		: undefined;
	if (!token)
		throw new Error("No wrangler login; run pnpm exec wrangler login.");
	return token;
}

const source = `export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (["/health", "/healthz", "/api/version"].includes(url.pathname))
			return Response.json({ ok: true, build: env.BUILD });
		if (url.pathname === "/api/internal/test-session")
			return env.BROKEN === "1"
				? new Response("broken build", { status: 500 })
				: new Response("not here", { status: 404 });
		return new Response("<!doctype html><title>canary</title>", { headers: { "content-type": "text/html" } });
	},
};
`;

function deployCanary(build: string, broken: boolean, secret: string) {
	writeFileSync(join(dir, "worker.mjs"), source);
	writeFileSync(
		join(dir, "wrangler.jsonc"),
		JSON.stringify({
			name: NAME,
			main: "worker.mjs",
			compatibility_date: "2026-11-01",
			workers_dev: true,
			vars: { BUILD: build, BROKEN: broken ? "1" : "0" },
		}),
	);
	writeFileSync(
		join(dir, "secrets.json"),
		JSON.stringify({ CANARY_SECRET: secret }),
		{
			mode: 0o600,
		},
	);
	wrangler([
		"deploy",
		"--config",
		join(dir, "wrangler.jsonc"),
		"--secrets-file",
		join(dir, "secrets.json"),
	]);
}

async function api<T>(token: string, path: string, init: RequestInit = {}) {
	const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
	});
	return { status: response.status, body: (await response.json()) as T };
}

async function servedBuild(url: string) {
	for (let i = 0; i < 30; i++) {
		try {
			const body = (await (
				await fetch(url, { headers: { "cache-control": "no-cache" } })
			).json()) as {
				build?: string;
			};
			if (body.build) return body.build;
		} catch {}
		await new Promise((r) => setTimeout(r, 2000));
	}
	return null;
}

const stamp = Date.now().toString(36);
const good = `good-${stamp}`;
const bad = `bad-${stamp}`;
let exitCode = 1;
try {
	const token = loginToken();
	const account = (await api<{ result: { id: string }[] }>(token, "/accounts"))
		.body.result[0]?.id;
	const subdomain = (
		await api<{ result: { subdomain: string } }>(
			token,
			`/accounts/${account}/workers/subdomain`,
		)
	).body.result.subdomain;
	const base = `https://${NAME}.${subdomain}.workers.dev`;
	const overrides = [
		"--target",
		"development",
		"--workers",
		`web=${NAME}`,
		"--site-url",
		`${base}/api/version`,
		"--edge-url",
		"",
		"--no-origin",
	];

	log(`1. Deploying the good canary (${good}).`);
	deployCanary(good, false, "one");
	log(`   ${base} serves ${await servedBuild(`${base}/api/version`)}`);

	log("2. Recording the rollback point.");
	const point = join(dir, "point.json");
	execFileSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"scripts/after-deploy-check.ts",
			"capture",
			...overrides,
			"--out",
			point,
		],
		{
			stdio: "inherit",
		},
	);
	const recorded = JSON.parse(readFileSync(point, "utf8")) as {
		builds: { site: string };
		workers: { web: { versions: { versionId: string; percentage: number }[] } };
	};
	log(
		`   point: build ${recorded.builds.site}, version ${recorded.workers.web.versions[0]?.versionId}`,
	);

	log(`3. Deploying the broken canary (${bad}, CANARY_SECRET changed).`);
	deployCanary(bad, true, "two");
	log(`   ${base} serves ${await servedBuild(`${base}/api/version`)}`);

	log(
		"4. An unforced rollback (what wrangler versions deploy sends) is refused:",
	);
	const unforced = await api<{
		success: boolean;
		errors: { code: number; message: string }[];
	}>(token, `/accounts/${account}/workers/scripts/${NAME}/deployments`, {
		method: "POST",
		body: JSON.stringify({
			strategy: "percentage",
			versions: recorded.workers.web.versions.map((v) => ({
				version_id: v.versionId,
				percentage: v.percentage,
			})),
		}),
	});
	log(
		`   ${unforced.status} ${JSON.stringify(unforced.body.errors?.[0] ?? unforced.body.success)}`,
	);

	log("5. Running the check against the broken canary.");
	const check = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"scripts/after-deploy-check.ts",
			"check",
			...overrides,
			"--base",
			base,
			"--point",
			point,
			"--artifacts",
			join(dir, "artifacts"),
			"--result",
			join(dir, "result.json"),
			"--summary",
			join(dir, "summary.md"),
			"--verify-timeout",
			"180000",
		],
		{
			stdio: "inherit",
			// The canary's test-session route ignores the token; no real one is sent anywhere.
			env: {
				...process.env,
				YTIMESY_TEST_SESSION_TOKEN: "development-proof-not-a-token",
			},
		},
	);
	const result = JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) as {
		action: string;
		verified: boolean | null;
	};
	const after = await servedBuild(`${base}/api/version`);
	log(
		`   check exit ${check.status}, action ${result.action}, verified ${result.verified}; ${base} serves ${after}`,
	);
	const proved =
		check.status === 1 &&
		result.action === "rolled-back" &&
		result.verified === true &&
		after === good;
	log(
		proved
			? "PROVED: the broken build was caught and rolled back to the good one."
			: "NOT PROVED.",
	);
	exitCode = proved ? 0 : 1;
} finally {
	try {
		wrangler(["delete", "--name", NAME, "--force"]);
		log("6. Deleted the canary.");
	} catch {
		log(
			`6. Could not delete the canary; run: pnpm exec wrangler delete --name ${NAME} --force`,
		);
	}
	rmSync(dir, { recursive: true, force: true });
}
process.exit(exitCode);
