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

/** The line the runner stops with. */
export function pendingMigrationsMessage(pending: readonly string[]): string {
	return [
		`The development database is missing ${pending.length} migration(s) this code needs:`,
		...pending.map((file) => `  ${file}`),
		"Apply them to the DEVELOPMENT database (never production): pnpm db:migrate --apply --only <file>, one at a time.",
		"To start anyway: YTIMESY_DEV_SKIP_MIGRATION_CHECK=1.",
	].join("\n");
}
