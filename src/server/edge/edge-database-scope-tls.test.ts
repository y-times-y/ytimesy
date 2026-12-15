import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * The edge reaches Postgres through Hyperdrive, which does not speak TLS. A
 * database scope that leaves out its certificate argument falls back to
 * DATABASE_SSL_CA and asks Hyperdrive for TLS: "The server does not support
 * SSL connections". The scheduled tick's failure path did this, so every
 * failed cron job's blip record and owner-alert claim failed (2026-12-14).
 */
const SCOPES: Record<string, number> = {
	withDatabaseScope: 3,
	openDatabaseScope: 2,
};

it("every edge database scope names its certificate (null for Hyperdrive) instead of falling back to DATABASE_SSL_CA", () => {
	const dir = import.meta.dirname;
	const missing: string[] = [];
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
		const text = readFileSync(join(dir, name), "utf8");
		if (!/(?:with|open)DatabaseScope\(/.test(text)) continue;
		const source = ts.createSourceFile(
			name,
			text,
			ts.ScriptTarget.Latest,
			true,
		);
		const visit = (node: ts.Node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text in SCOPES &&
				node.arguments.length < SCOPES[node.expression.text]
			) {
				const line =
					source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
				missing.push(`${name}:${line}`);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	expect(missing).toEqual([]);
});
