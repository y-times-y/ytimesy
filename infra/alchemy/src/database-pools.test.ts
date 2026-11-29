import assert from "node:assert/strict";
import { test } from "node:test";
import {
	INTERACTIVE_CONNECTION_LIMIT,
	INTERACTIVE_HYPERDRIVE,
	interactiveOrigin,
	POOLER_ORIGIN,
} from "./database-pools.ts";

const ref = "abcdefghijklmnopqrst";

test("the interactive config reaches the same database through the stage's pooler", () => {
	for (const url of [
		`postgresql://postgres:pa%40ss@db.${ref}.supabase.co:5432/postgres`,
		`postgresql://postgres.${ref}:pa%40ss@aws-0-us-east-2.pooler.supabase.com:6543/postgres`,
	])
		assert.deepEqual(interactiveOrigin(url, POOLER_ORIGIN.production), {
			scheme: "postgres",
			host: "aws-0-us-east-2.pooler.supabase.com",
			port: 5432,
			database: "postgres",
			user: `postgres.${ref}`,
			password: "pa@ss",
		});
});

test("refuses a URL without a project or a password", () => {
	assert.throws(() => interactiveOrigin("postgresql://u:p@localhost/db", POOLER_ORIGIN.development), /no Supabase project/);
	assert.throws(() => interactiveOrigin(`postgresql://postgres@db.${ref}.supabase.co/postgres`, POOLER_ORIGIN.development), /no password/);
});

test("each stage has its own interactive config, at Hyperdrive's minimum", () => {
	assert.notEqual(INTERACTIVE_HYPERDRIVE.development, INTERACTIVE_HYPERDRIVE.production);
	assert.equal(INTERACTIVE_CONNECTION_LIMIT, 5);
});
