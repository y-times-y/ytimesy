import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { UNSAVED_EC2_CHATS_SQL } from "./host-scaling-live";

/**
 * 2026-12-05: one real chat from the owner's Nov 30 EC2 trial (never saved,
 * its host long replaced) held every host up for hours. A save runs at the end
 * of every EC2 turn, so a chat with no save at all that has been idle for 72
 * hours predates saving and cannot hold unsaved work.
 */
let db: PGlite;
const ago = (hours: number) =>
	new Date(Date.now() - hours * 3_600_000).toISOString();

async function chat(
	id: string,
	over: { updated: number; saved?: number | null; machine?: string },
) {
	await db.query(
		`insert into agent_session(id,user_id,project_id,provider_ref,machine_provider,parent_session_id,updated_at,ec2_wip_saved_at)
		 values($1,'real-user','p',$2,'ec2',null,$3,$4)`,
		[
			id,
			over.machine ?? `vm-${id}`,
			ago(over.updated),
			over.saved === undefined || over.saved === null ? null : ago(over.saved),
		],
	);
}
const unsaved = async () =>
	(await db.query<{ id: string }>(UNSAVED_EC2_CHATS_SQL, [20])).rows
		.map((row) => row.id)
		.sort();

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create table agent_session(
		id text primary key, user_id text, project_id text, provider_ref text,
		machine_provider text, parent_session_id text, updated_at timestamptz, ec2_wip_saved_at timestamptz)`);
});

describe("stale never-saved chats do not hold a host up", () => {
	it("ignores a chat with no save at all that has been idle for more than 72 hours", async () => {
		await chat("ghost", { updated: 96 });
		expect(await unsaved()).toEqual([]);
	});

	it("still wants a never-saved chat that was used within 72 hours", async () => {
		await chat("recent", { updated: 5 });
		await chat("two-days", { updated: 71 });
		expect(await unsaved()).toEqual(["recent", "two-days"]);
	});

	it("still wants a chat that WAS saved once but changed since, however old", async () => {
		await chat("changed-since", { updated: 200, saved: 300 });
		// saved 300 h ago, last write 200 h ago: the save is older than the write.
		expect(await unsaved()).toEqual(["changed-since"]);
	});

	it("does not want a chat whose save is newer than every write on its machine", async () => {
		await chat("safe", { updated: 10, saved: 2 });
		expect(await unsaved()).toEqual([]);
	});
});
