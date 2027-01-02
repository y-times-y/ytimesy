import "@tanstack/react-start/server-only";
import { z } from "zod";

const optionalSecret = z.preprocess(
	(value) => (value === "" || value == null ? undefined : value),
	z.string().min(1).optional(),
);

const configuration = z.object({
	DATABASE_POOL_MAX: z.preprocess(
		(value) => (value === "" ? undefined : value),
		z.coerce.number().int().min(1).max(20).default(2),
	),
	APP_URL: z.url(),
	BETTER_AUTH_SECRET: z.string().min(32),
	// Dedicated token-vault key; falls back to BETTER_AUTH_SECRET when unset.
	TOKEN_VAULT_KEY: z.preprocess(
		(value) => (value === "" || value == null ? undefined : value),
		z.string().min(32).optional(),
	),
	// On Workers connections come from Hyperdrive per request; the URL is unused.
	DATABASE_URL: z.string().refine((value) => {
		if (process.env.YTIMESY_DATABASE_VIA_HYPERDRIVE === "1") return true;
		try {
			const url = new URL(value);
			return (
				["postgres:", "postgresql:"].includes(url.protocol) &&
				url.searchParams.get("sslmode") === "verify-full"
			);
		} catch {
			return false;
		}
	}, "Use a PostgreSQL URL with sslmode=verify-full"),
	GITHUB_OAUTH_CLIENT_ID: z.string().min(1),
	GITHUB_OAUTH_CLIENT_SECRET: z.string().min(1),
	GITHUB_APP_CLIENT_ID: z.string().min(1),
	GITHUB_APP_CLIENT_SECRET: z.string().min(1),
	GITHUB_APP_SLUG: z.string().regex(/^[a-z0-9-]+$/),
	GOOGLE_CLIENT_ID: optionalSecret,
	GOOGLE_CLIENT_SECRET: optionalSecret,
	APPLE_TEAM_ID: optionalSecret,
	APPLE_SIGN_IN_KEY_ID: optionalSecret,
	APPLE_SIGN_IN_PRIVATE_KEY: optionalSecret,
	APPLE_PUSH_KEY_ID: optionalSecret,
	APPLE_PUSH_PRIVATE_KEY: optionalSecret,
});
function parse<T extends z.ZodType>(schema: T): z.infer<T> {
	const parsed = schema.safeParse(process.env);
	if (!parsed.success)
		throw new Error(
			`Missing or invalid server configuration: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
		);
	return parsed.data;
}

export function serverConfig() {
	return parse(configuration);
}

/** Only what the database pool reads, so a process without the web app's settings (an eval bridge) can open it. */
export function databaseConfig() {
	return parse(
		configuration.pick({ DATABASE_URL: true, DATABASE_POOL_MAX: true }),
	);
}

/** Only the token vault's keys. */
export function vaultConfig() {
	return parse(
		configuration.pick({ BETTER_AUTH_SECRET: true, TOKEN_VAULT_KEY: true }),
	);
}
