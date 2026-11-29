/**
 * Two Hyperdrive configurations to the same database, so a flood of turn
 * writes can never starve a person's click: the web Worker (sends, steers,
 * Stop, queued-message controls, reads) gets its own, and the edge executor
 * (chat objects, box ports, jobs: turn progress, checkpoints, finalizes)
 * keeps the existing one. Each has its own origin connection limit; their sum
 * stays inside what the session-mode pooler can serve.
 *
 * On 2026-11-29 the single 5-connection config made a 0.03 ms query wait up
 * to 4.5 s in the Worker while transcript writes held the connections.
 */
export const INTERACTIVE_HYPERDRIVE = {
	development: "ytimesy-development-postgres-interactive",
	production: "ytimesy-production-postgres-interactive",
} as const;

/** The interactive config's origin connections (Hyperdrive's minimum is 5). */
export const INTERACTIVE_CONNECTION_LIMIT = 5;

/** The Supabase CA both existing configs verify the pooler with (verify-full). */
export const SUPABASE_CA_CERTIFICATE_ID = "d3acc840-9294-4cef-ae93-10f7b2ad8ef8";

/** Where each stage's pooler is (the existing configs' origins). */
export const POOLER_ORIGIN = {
	development: { host: "aws-0-us-west-2.pooler.supabase.com", port: 5432 },
	production: { host: "aws-0-us-east-2.pooler.supabase.com", port: 5432 },
} as const;

/**
 * The interactive config's origin from the web Worker's DATABASE_URL secret
 * (the same database and password): the pooler's session mode, whose user
 * is `postgres.<project ref>`.
 */
export function interactiveOrigin(
	databaseUrl: string,
	pooler: { readonly host: string; readonly port: number },
) {
	const url = new URL(databaseUrl);
	const ref =
		/^postgres\.([a-z0-9]{20})$/.exec(decodeURIComponent(url.username))?.[1] ??
		/^db\.([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname)?.[1] ??
		/^postgres\.([a-z0-9]{20})$/.exec(url.hostname)?.[1];
	if (!ref) throw new Error("DATABASE_URL names no Supabase project.");
	const password = decodeURIComponent(url.password);
	if (!password) throw new Error("DATABASE_URL has no password.");
	return {
		scheme: "postgres" as const,
		host: pooler.host,
		port: pooler.port,
		database: url.pathname.replace(/^\//, "") || "postgres",
		user: `postgres.${ref}`,
		password,
	};
}
