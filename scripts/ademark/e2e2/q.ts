// Read-only SQL against a stack's throwaway database: tsx q.ts <stack.json> "<sql>"
import { readFileSync } from "node:fs";
import pg from "pg";

const [file, sql] = process.argv.slice(2);
const { databaseUrl } = JSON.parse(readFileSync(file as string, "utf8"));
if (!/\/(ademark|e2e2)_\w+$/.test(databaseUrl))
	throw new Error("not a throwaway db");
const c = new pg.Client({ connectionString: databaseUrl });
await c.connect();
const r = await c.query(sql as string);
console.log(JSON.stringify(r.rows, null, 1));
await c.end();
