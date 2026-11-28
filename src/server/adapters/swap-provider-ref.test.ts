import { PGlite } from "@electric-sql/pglite";
import { beforeAll, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("./database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

import { swapAgentSessionProviderRef } from "./agent-sessions";

const SESSION = "11111111-2222-3333-4444-555555555555";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		`create table agent_session(id uuid primary key, provider_ref text, status text, updated_at timestamptz);
		 insert into agent_session values('${SESSION}','vm-old','ready',now())`,
	);
});

it("only one of two racing swaps from the same machine wins, and the chat ends with one owner", async () => {
	const results = await Promise.all([
		swapAgentSessionProviderRef(SESSION, "vm-old", "vm-a"),
		swapAgentSessionProviderRef(SESSION, "vm-old", "vm-b"),
	]);
	expect(results.filter(Boolean)).toHaveLength(1);
	const row = await db.query<{ provider_ref: string }>(
		"select provider_ref from agent_session",
	);
	expect(["vm-a", "vm-b"]).toContain(row.rows[0]?.provider_ref);
	expect(await swapAgentSessionProviderRef(SESSION, "vm-old", "vm-c")).toBe(
		false,
	);
});
