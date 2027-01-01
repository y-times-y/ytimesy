/**
 * Publishes a release of the AWS origin (docs/aws-origin-runbook.md):
 *
 *   node --import tsx scripts/publish-origin.ts              # build, upload, write settings, move the pointer
 *   node --import tsx scripts/publish-origin.ts --env-only   # rewrite the settings and restart, same release
 *   node --import tsx scripts/publish-origin.ts --rollback   # point back at the previous release
 *   node --import tsx scripts/publish-origin.ts --prune      # also delete settings the env file does not name (kept by default)
 *   node --import tsx scripts/publish-origin.ts --dry-run    # build and list what would be written; no AWS call
 *   node --import tsx scripts/publish-origin.ts --rolling       # servers take the release one at a time (leave the tunnel, restart, rejoin); only once every server runs the rolling update script
 *   node --import tsx scripts/publish-origin.ts --release-only  # build, check, upload and move the pointer; writes and deletes no setting (needs only AWS access)
 *
 * Needs the AWS CLI and AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (the keys
 * scripts/infra.ts uses), the stack from `infra.ts deploy aws-origin`, and
 * for a publish PRODUCTION_ENV_FILE and SUPABASE_CA_CERT (the account secrets
 * scripts/deploy-production-from-secret.ts reads) plus the YTIMESY_ORIGIN_SET_*
 * settings scripts/origin-env.ts lists.
 *
 * The release is one tarball (the web build .output/, the edge origin bundle,
 * the lockfile the instance installs production dependencies from), named by
 * its content hash under releases/ in the release bucket. The instance's
 * timer applies whatever /ytimesy/origin/release names, within a minute, and
 * rolls back on its own if the new release fails its health check. The
 * pointer is written last, so an instance never sees a half-uploaded release.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	ORIGIN,
	ORIGIN_PARAMETERS,
	ORIGIN_REGION,
} from "../infra/alchemy/src/origin-fleet";
import { RELEASED_ASSETS_PREFIX } from "../src/server/node/released-assets";
import { buildOrigin } from "./build-origin";
import { bootCheck } from "./origin-boot-check";
import {
	changedParameters,
	originEnvironment,
	staleParameters,
} from "./origin-env";
import { acceptedBy, rollServers } from "./origin-rollout";
import { assertBuiltAnalytics } from "./production-settings";
import { serverNode } from "./server-node";

const root = resolve(import.meta.dirname, "..");
const flag = (name: string) => process.argv.includes(name);
const dryRun = flag("--dry-run");
/** Deleting settings the env file does not name is opt-in: SSM keeps no history for a deleted parameter. */
const prune = flag("--prune");

/** The AWS CLI, with the region fixed and secrets only ever passed as files. */
function aws(args: string[], options: { allowFailure?: boolean } = {}): string {
	try {
		return execFileSync("aws", [...args, "--region", ORIGIN_REGION], {
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		}).trim();
	} catch (error) {
		if (options.allowFailure) return "";
		throw error;
	}
}

function putParameter(
	folder: string,
	name: string,
	value: string,
	type: "String" | "SecureString",
) {
	const file = join(folder, "parameter.json");
	writeFileSync(
		file,
		JSON.stringify({
			Name: name,
			Value: value,
			Type: type,
			Tier: "Standard",
			Overwrite: true,
		}),
		{ mode: 0o600 },
	);
	aws(["ssm", "put-parameter", "--cli-input-json", `file://${file}`]);
}

function getParameter(name: string): string {
	return aws(
		[
			"ssm",
			"get-parameter",
			"--name",
			name,
			"--with-decryption",
			"--query",
			"Parameter.Value",
			"--output",
			"text",
		],
		{ allowFailure: true },
	);
}

/** The stored settings by full name, or null when they cannot be read. */
function storedSettings(): Map<string, string> | null {
	const raw = aws(
		[
			"ssm",
			"get-parameters-by-path",
			"--path",
			ORIGIN_PARAMETERS.envPrefix,
			"--recursive",
			"--with-decryption",
			"--query",
			"Parameters[].[Name,Value]",
			"--output",
			"json",
		],
		{ allowFailure: true },
	);
	return raw ? new Map(JSON.parse(raw) as [string, string][]) : null;
}

/** The release tarball: what the instance extracts and installs production dependencies for. */
function buildRelease(folder: string): {
	file: string;
	key: string;
	/** The release's hashed client files. */
	assets: string;
} {
	execFileSync("pnpm", ["build:node"], { cwd: root, stdio: "inherit" });
	// Before anything is uploaded: the site must record its visitors.
	const client = join(root, ".output/public/assets");
	assertBuiltAnalytics(
		process.env.VITE_POSTHOG_PROJECT_TOKEN,
		readdirSync(client)
			.filter((name) => name.endsWith(".js"))
			.map((name) => readFileSync(join(client, name), "utf8")),
	);
	const stage = join(folder, "release");
	mkdirSync(stage, { recursive: true });
	cpSync(join(root, ".output"), join(stage, "output"), { recursive: true });
	copyFileSync(
		join(root, ".ytimesy/origin/origin.mjs"),
		join(stage, "origin.mjs"),
	);
	for (const name of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
		copyFileSync(join(root, name), join(stage, name));
	// Before anything is uploaded: the release must start on the instance
	// (every package its server files import is declared; see origin-boot-check.ts).
	bootCheck(stage, serverNode(root));
	const file = join(folder, "release.tgz");
	execFileSync("tar", ["-czf", file, "-C", stage, "."]);
	const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
	return {
		file,
		key: `releases/${hash.slice(0, 32)}.tgz`,
		assets: join(stage, "output/public/assets"),
	};
}

/**
 * Puts the release's hashed files where every server can read them, before any
 * server hears of the release: a page from the first server on the new build
 * can ask the other one, still on the old build, for its styles
 * (src/server/node/released-assets.ts). A name never changes meaning, so
 * writing one again is harmless.
 */
function uploadClientFiles(assets: string) {
	aws([
		"s3",
		"cp",
		assets,
		`s3://${ORIGIN.bucket}/${RELEASED_ASSETS_PREFIX}`,
		"--recursive",
		"--only-show-errors",
	]);
}

/** The servers in service now (the Auto Scaling group). */
function originInstances(): string[] {
	const out = aws([
		"autoscaling",
		"describe-auto-scaling-groups",
		"--auto-scaling-group-names",
		ORIGIN.group,
		"--query",
		"AutoScalingGroups[0].Instances[?LifecycleState=='InService'].InstanceId",
		"--output",
		"json",
	]);
	return JSON.parse(out || "[]") as string[];
}

/** Moves the pointer, then the servers restart on it one at a time. */
async function switchServers(releaseKey: string, movePointer: () => void) {
	const releaseId = releaseKey.replace(/^releases\//, "").replace(/\.tgz$/, "");
	const started = Date.now();
	await rollServers({
		servers: originInstances(),
		movePointer,
		setRollout: (value) =>
			putParameter(folder, ORIGIN_PARAMETERS.rollout, value, "String"),
		reports: () => {
			const raw = aws(
				[
					"logs",
					"filter-log-events",
					"--log-group-name",
					ORIGIN.logGroup,
					"--start-time",
					String(started),
					"--filter-pattern",
					`"${releaseId}"`,
					"--query",
					"events[].message",
					"--output",
					"json",
				],
				{ allowFailure: true },
			);
			return acceptedBy(raw ? (JSON.parse(raw) as string[]) : [], releaseId);
		},
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		now: Date.now,
		log: (line) => console.log(line),
		pollMs: 10_000,
	});
}

const folder = mkdtempSync(join(tmpdir(), "ytimesy-origin-"));
try {
	if (flag("--rollback")) {
		const previous = getParameter(ORIGIN_PARAMETERS.releasePrevious);
		if (!previous)
			throw new Error("There is no previous release to go back to.");
		await switchServers(previous, () => {
			putParameter(folder, ORIGIN_PARAMETERS.release, previous, "String");
			putParameter(
				folder,
				ORIGIN_PARAMETERS.envRevision,
				new Date().toISOString(),
				"String",
			);
		});
		console.log(`The origin is back on ${previous}.`);
		process.exit(0);
	}

	const envOnly = flag("--env-only");
	// A release alone: every setting stays exactly as it is, so no production
	// env file is needed (the GitHub "Deploy origin" workflow uses this).
	const releaseOnly = flag("--release-only");
	if (releaseOnly && (envOnly || prune))
		throw new Error(
			"--release-only cannot be combined with --env-only or --prune.",
		);
	const environment = releaseOnly
		? { variables: new Map<string, string>(), problems: [] as string[] }
		: originEnvironment({
				productionEnvFile: process.env.PRODUCTION_ENV_FILE ?? "",
				supabaseCaCertificate: process.env.SUPABASE_CA_CERT,
				processEnv: process.env,
				// The deploy hands over the web Worker's computed runtime (never written to a file).
				...(process.env.YTIMESY_ORIGIN_RUNTIME_JSON
					? {
							runtime: JSON.parse(
								process.env.YTIMESY_ORIGIN_RUNTIME_JSON,
							) as Record<string, string>,
						}
					: {}),
			});
	if (environment.problems.length)
		throw new Error(
			`The origin settings are not ready:\n- ${environment.problems.join("\n- ")}`,
		);

	if (!envOnly) await buildOrigin();
	const release = envOnly ? null : buildRelease(folder);
	console.log(
		`Settings (${environment.variables.size}): ${[...environment.variables.keys()].join(", ")}`,
	);
	if (release) console.log(`Release ${release.key}`);
	if (dryRun) {
		console.log("Dry run: nothing was uploaded or written.");
		process.exit(0);
	}

	if (release) {
		aws([
			"s3",
			"cp",
			release.file,
			`s3://${ORIGIN.bucket}/${release.key}`,
			"--only-show-errors",
		]);
		uploadClientFiles(release.assets);
	}
	const stored = releaseOnly ? new Map<string, string>() : storedSettings();
	const changed = changedParameters(
		stored,
		environment.variables,
		ORIGIN_PARAMETERS.envPrefix,
	);
	for (const [name, value] of changed)
		putParameter(
			folder,
			`${ORIGIN_PARAMETERS.envPrefix}${name}`,
			value,
			"SecureString",
		);
	if (!releaseOnly)
		console.log(
			stored
				? `Wrote ${changed.size} changed setting(s) of ${environment.variables.size}.`
				: `Wrote all ${changed.size} settings: the stored ones could not be read.`,
		);
	const stale = staleParameters(
		[...(stored?.keys() ?? [])],
		environment.variables,
		ORIGIN_PARAMETERS.envPrefix,
	);
	if (releaseOnly) {
		// Settings were not touched: nothing to keep and nothing to delete.
	} else if (stale.length > 0 && !prune)
		console.warn(
			`Kept ${stale.length} origin setting(s) the env file does not name (pass --prune to delete): ${stale.map((n) => n.slice(ORIGIN_PARAMETERS.envPrefix.length)).join(", ")}`,
		);
	else
		for (let at = 0; at < stale.length; at += 10)
			aws(["ssm", "delete-parameters", "--names", ...stale.slice(at, at + 10)]);

	const current = getParameter(ORIGIN_PARAMETERS.release);
	const movePointer = () => {
		if (release) {
			if (current && current !== release.key)
				putParameter(
					folder,
					ORIGIN_PARAMETERS.releasePrevious,
					current,
					"String",
				);
			putParameter(folder, ORIGIN_PARAMETERS.release, release.key, "String");
		}
		// Last: the pointer moves only now, so no instance sees a partial set.
		putParameter(
			folder,
			ORIGIN_PARAMETERS.envRevision,
			new Date().toISOString(),
			"String",
		);
	};
	// New settings restart the servers as a release does, so they take turns too.
	const target = release?.key ?? current;
	if (target && (flag("--rolling") || !release))
		await switchServers(target, movePointer);
	else movePointer();
	console.log(
		`Published${release ? ` ${release.key}` : " the settings"}; instances apply it within a minute (watch /ytimesy/origin in CloudWatch Logs).`,
	);
} finally {
	rmSync(folder, { recursive: true, force: true });
}
