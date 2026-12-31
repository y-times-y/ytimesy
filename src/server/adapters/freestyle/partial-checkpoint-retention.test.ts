import { PGlite } from "@electric-sql/pglite";
import { beforeAll, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("../database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

import { archivedChatsToRelease } from "../archive";
import { checkpointExecutorId } from "../checkpoints/records";
import {
	idleChatMachineIds,
	leastRecentlyUsedEvictionCandidates,
	overSavedCapMachineIds,
} from "./storage-retention";

const chat = (index: number) => `00000000-0000-0000-0000-00000000000${index}`;

beforeAll(async () => {
	db = new PGlite();
	await db.exec(`
		create table agent_session(id uuid primary key, user_id text, provider_ref text, status text default 'ready',
			turn_status text default 'completed', chat_role text, parent_session_id uuid, archived_at timestamptz,
			machine_released_at timestamptz, updated_at timestamptz default now() - interval '30 days');
		create table session_checkpoint(session_id uuid, executor_id text, created_at timestamptz default now());
		create table session_checkpoint_failure(session_id uuid, retry_after timestamptz);
		create table workspace(provider_ref text);
		create table environment_build(provider_ref text);
		create table workspace_retention(vm_id text, phase text);
		insert into agent_session(id, user_id, provider_ref) values
			('${chat(1)}','u','vm-whole'), ('${chat(2)}','u','vm-partial'), ('${chat(3)}','u','vm-none');
		insert into agent_session(id, user_id, provider_ref, archived_at) values
			('${chat(4)}','u','vm-archived-partial', now() - interval '1 day');`);
	for (const [session, vm, complete] of [
		[chat(1), "vm-whole", true],
		[chat(2), "vm-partial", false],
		[chat(4), "vm-archived-partial", false],
	] as const)
		await db.query(
			"insert into session_checkpoint(session_id, executor_id) values($1,$2)",
			[session, checkpointExecutorId(vm, complete)],
		);
});

it("a machine with only a partial copy is not deleted by the idle sweep or the archive release", async () => {
	const idle = await idleChatMachineIds();
	expect(idle).toContain("vm-whole");
	expect(idle).not.toContain("vm-partial");
	expect(await archivedChatsToRelease()).toEqual([]);
	expect(await overSavedCapMachineIds()).toEqual([]);
});

it("eviction neither takes such a machine nor wakes it again for the same copy", async () => {
	const candidates = Object.fromEntries(
		(await leastRecentlyUsedEvictionCandidates()).map((candidate) => [
			candidate.vmId,
			candidate,
		]),
	);
	expect(candidates["vm-whole"]).toMatchObject({ checkpointed: true });
	expect(candidates["vm-partial"]).toEqual({
		vmId: "vm-partial",
		checkpointed: false,
		sessionsToCapture: [],
	});
	expect(candidates["vm-none"]).toMatchObject({
		sessionsToCapture: [{ id: chat(3) }],
	});
});
