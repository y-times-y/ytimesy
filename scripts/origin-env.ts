/**
 * The environment the AWS origin runs with (scripts/publish-origin.ts writes
 * it to SSM Parameter Store, one SecureString per variable, under
 * /ytimesy/origin/env/): the production env file the deploy already reads
 * from the PRODUCTION_ENV_FILE account secret, with
 *
 * - deploy-only credentials left out (the origin never needs them);
 * - DATABASE_URL taken only from YTIMESY_ORIGIN_SET_DATABASE_URL (the origin
 *   uses the Supabase session pooler, not the Hyperdrive one the Workers
 *   use), and DATABASE_SSL_CA from the SUPABASE_CA_CERT secret;
 * - any other value overridden by a YTIMESY_ORIGIN_SET_<NAME> variable.
 *
 * Names and sizes are reported; a value is never printed.
 */
import { parseProductionEnvSecret } from "./production-env-secret";

/** SSM standard tier stores a value of up to 4 KB. */
export const SSM_STANDARD_VALUE_BYTES = 4096;

/** Variables the origin must have; publishing refuses without them. */
export const ORIGIN_REQUIRED_VARIABLES = [
	"DATABASE_URL",
	"DATABASE_SSL_CA",
	"YTIMESY_EDGE_URL",
	"ORIGIN_SHIM_SECRET",
	"YTIMESY_ORIGIN_SHIM_URL",
	"YTIMESY_ORIGIN_SIGNING_SECRET",
] as const;

/** Deploy-time credentials and names the origin takes from elsewhere. */
const NOT_FOR_THE_ORIGIN =
	/^(CLOUDFLARE_(DEPLOY|API)_TOKEN|AWS_[A-Z_]+|SUPABASE_ACCESS_TOKEN|DATABASE_URL|YTIMESY_GO_LIVE)$/;

/**
 * Settings only a Worker uses: the origin reads Postgres directly (not through
 * Hyperdrive), runs no Alchemy deploy, and is not where boxes are pointed.
 */
const WORKER_ONLY =
	/^(ALCHEMY_[A-Z_]+|YTIMESY_DATABASE_VIA_HYPERDRIVE|YTIMESY_ORIGIN_URLS)$/;

export const ORIGIN_OVERRIDE_PREFIX = "YTIMESY_ORIGIN_SET_";

/** A production env file value (quoted values keep their escapes) as the plain string. */
export function plainValue(raw: string): string {
	if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))
		return raw
			.slice(1, -1)
			.replace(/\\(["\\n])/g, (_, character: string) =>
				character === "n" ? "\n" : character,
			);
	return raw;
}

/**
 * A certificate with real line breaks. The CA reaches this script as an account
 * secret, and a secret stored on one line carries its line breaks as the two
 * characters backslash-n: left as they are, pg cannot read the certificate and
 * every connection fails with "self-signed certificate in certificate chain"
 * (the origin's first web boot, 2026-12-02).
 */
export function pemWithNewlines(pem: string): string {
	const text = pem.trim();
	return text.includes("\n") ? text : text.replace(/\\n/g, "\n");
}

export type OriginEnvironment = {
	/** NAME to value, in name order. */
	readonly variables: ReadonlyMap<string, string>;
	/** Why it cannot be published; empty when it can. */
	readonly problems: readonly string[];
};

export function originEnvironment(input: {
	readonly productionEnvFile: string;
	readonly supabaseCaCertificate: string | undefined;
	readonly processEnv: Readonly<Record<string, string | undefined>>;
	/**
	 * The web Worker's whole runtime as the deploy computed it (its account
	 * secrets and every setting the deploy adds): the origin serves the same app,
	 * so it gets the same settings, or the two drift (the origin once lacked 56:
	 * the user hub, realtime, usage limits, EC2 placement). Plain values.
	 */
	readonly runtime?: Readonly<Record<string, string>>;
}): OriginEnvironment {
	const variables = new Map<string, string>();
	for (const [name, raw] of parseProductionEnvSecret(input.productionEnvFile))
		if (!NOT_FOR_THE_ORIGIN.test(name)) variables.set(name, plainValue(raw));
	for (const [name, value] of Object.entries(input.runtime ?? {}))
		if (value && !NOT_FOR_THE_ORIGIN.test(name) && !WORKER_ONLY.test(name))
			variables.set(name, value);
	if (input.supabaseCaCertificate)
		variables.set(
			"DATABASE_SSL_CA",
			pemWithNewlines(input.supabaseCaCertificate),
		);
	for (const [name, value] of Object.entries(input.processEnv)) {
		if (!name.startsWith(ORIGIN_OVERRIDE_PREFIX) || !value) continue;
		variables.set(name.slice(ORIGIN_OVERRIDE_PREFIX.length), value);
	}
	const problems: string[] = [];
	for (const [name, value] of variables) {
		if (!/^[A-Z][A-Z0-9_]*$/.test(name))
			problems.push(`${name} is not a usable variable name.`);
		else if (Buffer.byteLength(value) > SSM_STANDARD_VALUE_BYTES)
			problems.push(
				`${name} is ${Buffer.byteLength(value)} bytes; a standard-tier SSM parameter holds ${SSM_STANDARD_VALUE_BYTES}.`,
			);
	}
	for (const name of ORIGIN_REQUIRED_VARIABLES)
		if (!variables.get(name)) problems.push(`${name} is not set.`);
	const url = variables.get("DATABASE_URL");
	if (url && !/sslmode=verify-full/.test(url))
		problems.push("DATABASE_URL must carry sslmode=verify-full.");
	if (url && /sslrootcert=/.test(url))
		problems.push(
			"DATABASE_URL must not name a certificate file (DATABASE_SSL_CA holds the certificate).",
		);
	return {
		variables: new Map([...variables].sort(([a], [b]) => a.localeCompare(b))),
		problems,
	};
}

/** The parameter names (under the env prefix) that exist but are no longer wanted. */
export function staleParameters(
	existing: readonly string[],
	wanted: ReadonlyMap<string, string>,
	prefix: string,
): string[] {
	return existing.filter((name) => !wanted.has(name.slice(prefix.length)));
}

/**
 * The settings a publish would delete that nobody approved deleting. A publish
 * rewrites the origin's settings from the env it computed, so a setting that
 * env lacks is deleted from SSM for good (no history is kept). That once
 * removed the token vault key; a publish now stops until each removal is named
 * (YTIMESY_ORIGIN_ALLOW_REMOVE=NAME,NAME).
 */
export function unapprovedRemovals(
	stale: readonly string[],
	prefix: string,
	allowed: readonly string[],
): string[] {
	return stale
		.map((name) => name.slice(prefix.length))
		.filter((name) => !allowed.includes(name));
}
