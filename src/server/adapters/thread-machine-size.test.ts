import { PGlite } from "@electric-sql/pglite";
import { beforeAll, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("./database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

import {
	setFirstMachineSize,
	setThreadMachineSize,
	threadMachineSize,
} from "./thread-machine-size";

const ROOT = "11111111-2222-3333-4444-555555555555";
const CHILD = "11111111-2222-3333-4444-555555555556";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		`create table agent_session(id uuid primary key, user_id text, parent_session_id uuid, provider_ref text, machine_size text check (machine_size is null or machine_size in ('small','medium','large','extra-large')));
		 insert into agent_session values('${ROOT}','u',null,null,null),('${CHILD}','u','${ROOT}',null,null)`,
	);
});

it("sets and reads a root thread's size, and clears it", async () => {
	expect(await threadMachineSize("u", ROOT)).toBeNull();
	expect(await setThreadMachineSize("u", ROOT, "medium")).toBe(true);
	expect(await threadMachineSize("u", ROOT)).toBe("medium");
	expect(await setThreadMachineSize("u", ROOT, null)).toBe(true);
	expect(await threadMachineSize("u", ROOT)).toBeNull();
});

it("never sets another user's thread or a helper's (a helper shares or forks its parent's machine)", async () => {
	expect(await setThreadMachineSize("someone-else", ROOT, "large")).toBe(false);
	expect(await setThreadMachineSize("u", CHILD, "large")).toBe(false);
});

it("is null, not an error, before the column exists", async () => {
	const bare = new PGlite();
	await bare.exec(
		"create table agent_session(id uuid primary key, user_id text)",
	);
	const real = db;
	db = bare;
	expect(await threadMachineSize("u", ROOT)).toBeNull();
	db = real;
});

it("a first message's size is for a thread without a machine only", async () => {
	expect(await setFirstMachineSize("u", ROOT, "large")).toBe(true);
	expect(await threadMachineSize("u", ROOT)).toBe("large");
	await db.exec("update agent_session set provider_ref='vm-1'");
	expect(await setFirstMachineSize("u", ROOT, "small")).toBe(false);
	expect(await setFirstMachineSize("someone-else", ROOT, "small")).toBe(false);
	expect(await threadMachineSize("u", ROOT)).toBe("large");
});
