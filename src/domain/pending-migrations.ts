/**
 * Migration files the database has not recorded. The development runner
 * checks this before it starts: code that needs a table the database lacks
 * fails at the first use ("relation ... does not exist"), far from the cause.
 */
export function pendingMigrations(
	files: readonly string[],
	recordedVersions: readonly string[],
): string[] {
	const recorded = new Set(recordedVersions);
	return files
		.filter((file) => file.endsWith(".sql"))
		.filter((file) => !recorded.has(file.slice(0, 14)))
		.sort();
}

/**
 * How the runner's check connects: a database on this computer (the rehearsal
 * Postgres) speaks no TLS; a hosted one does, with a pooler certificate that is
 * not pinned (the migration tool does the same).
 */
export function devDatabaseSsl(
	connectionString: string,
): false | { rejectUnauthorized: false } {
	try {
		const host = new URL(connectionString).hostname;
		if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) return false;
	} catch {
		// An unreadable URL: the connection itself reports it.
	}
	return { rejectUnauthorized: false };
}

/** The line the runner stops with. */
export function pendingMigrationsMessage(pending: readonly string[]): string {
	return [
		`The development database is missing ${pending.length} migration(s) this code needs:`,
		...pending.map((file) => `  ${file}`),
		"Apply them to the DEVELOPMENT database (never production): pnpm db:migrate --apply --only <file>, one at a time.",
		"To start anyway: YTIMESY_DEV_SKIP_MIGRATION_CHECK=1.",
	].join("\n");
}
