/**
 * Publishes a release of the AWS origin (docs/aws-origin-runbook.md):
 *
 *   node --import tsx scripts/publish-origin.ts              # build, upload, write settings, move the pointer
 *   node --import tsx scripts/publish-origin.ts --env-only   # rewrite the settings and restart, same release
 *   node --import tsx scripts/publish-origin.ts --rollback   # point back at the previous release
 *   node --import tsx scripts/publish-origin.ts --dry-run    # build and list what would be written; no AWS call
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
import { buildOrigin } from "./build-origin";
import {
	originEnvironment,
	staleParameters,
	unapprovedRemovals,
} from "./origin-env";

const root = resolve(import.meta.dirname, "..");
const flag = (name: string) => process.argv.includes(name);
const dryRun = flag("--dry-run");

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

/** The release tarball: what the instance extracts and installs production dependencies for. */
function buildRelease(folder: string): { file: string; key: string } {
	execFileSync("pnpm", ["build:node"], { cwd: root, stdio: "inherit" });
	const stage = join(folder, "release");
	mkdirSync(stage, { recursive: true });
	cpSync(join(root, ".output"), join(stage, "output"), { recursive: true });
	copyFileSync(
		join(root, ".ytimesy/origin/origin.mjs"),
		join(stage, "origin.mjs"),
	);
	for (const name of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
		copyFileSync(join(root, name), join(stage, name));
	const file = join(folder, "release.tgz");
	execFileSync("tar", ["-czf", file, "-C", stage, "."]);
	const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
	return { file, key: `releases/${hash.slice(0, 32)}.tgz` };
}

const folder = mkdtempSync(join(tmpdir(), "ytimesy-origin-"));
try {
	if (flag("--rollback")) {
		const previous = getParameter(ORIGIN_PARAMETERS.releasePrevious);
		if (!previous)
			throw new Error("There is no previous release to go back to.");
		putParameter(folder, ORIGIN_PARAMETERS.release, previous, "String");
		putParameter(
			folder,
			ORIGIN_PARAMETERS.envRevision,
			new Date().toISOString(),
			"String",
		);
		console.log(
			`The origin pointer is back on ${previous}; instances apply it within a minute.`,
		);
		process.exit(0);
	}

	const envOnly = flag("--env-only");
	const environment = originEnvironment({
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

	const existing = aws([
		"ssm",
		"get-parameters-by-path",
		"--path",
		ORIGIN_PARAMETERS.envPrefix,
		"--recursive",
		"--query",
		"Parameters[].Name",
		"--output",
		"json",
	]);
	const stale = staleParameters(
		existing ? (JSON.parse(existing) as string[]) : [],
		environment.variables,
		ORIGIN_PARAMETERS.envPrefix,
	);
	const blocked = unapprovedRemovals(
		stale,
		ORIGIN_PARAMETERS.envPrefix,
		(process.env.YTIMESY_ORIGIN_ALLOW_REMOVE ?? "")
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean),
	);
	if (blocked.length)
		throw new Error(
			`Publishing would delete ${blocked.length} origin setting(s) that the computed env lacks, and SSM keeps no history of a deleted value: ${blocked.join(", ")}. Add them to the env, or approve the removal with YTIMESY_ORIGIN_ALLOW_REMOVE=${blocked.join(",")}. Nothing was uploaded or written.`,
		);

	if (release) {
		aws([
			"s3",
			"cp",
			release.file,
			`s3://${ORIGIN.bucket}/${release.key}`,
			"--only-show-errors",
		]);
	}
	for (const [name, value] of environment.variables)
		putParameter(
			folder,
			`${ORIGIN_PARAMETERS.envPrefix}${name}`,
			value,
			"SecureString",
		);
	for (let at = 0; at < stale.length; at += 10)
		aws(["ssm", "delete-parameters", "--names", ...stale.slice(at, at + 10)]);

	if (release) {
		const current = getParameter(ORIGIN_PARAMETERS.release);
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
	console.log(
		`Published${release ? ` ${release.key}` : " the settings"}; instances apply it within a minute (watch /ytimesy/origin in CloudWatch Logs).`,
	);
} finally {
	rmSync(folder, { recursive: true, force: true });
}
