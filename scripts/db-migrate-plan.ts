/**
 * How scripts/db-migrate.ts runs one migration file. A file whose first line is
 * `-- migrate:no-transaction` is split into statements (a statement ends at a
 * `;` at the end of a line; `--` comment lines are dropped) to run one by one
 * outside a transaction. Everything else runs as one string in one transaction.
 */
export const NO_TRANSACTION_MARKER = "-- migrate:no-transaction";

export function migrationPlan(sql: string): {
	transactional: boolean;
	statements: string[];
} {
	const firstLine = sql.split("\n", 1)[0]?.trim();
	if (firstLine !== NO_TRANSACTION_MARKER)
		return { transactional: true, statements: [sql] };
	const statements: string[] = [];
	let current: string[] = [];
	for (const line of sql.split("\n").slice(1)) {
		if (line.trim().startsWith("--")) continue;
		if (!line.trim() && !current.length) continue;
		current.push(line);
		if (line.trimEnd().endsWith(";")) {
			statements.push(current.join("\n").trim());
			current = [];
		}
	}
	if (current.join("").trim())
		throw new Error("A no-transaction migration must end with a semicolon.");
	return { transactional: false, statements };
}
