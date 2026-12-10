import { database } from "./database";

/**
 * Merging a duplicate computer into the one the person keeps (a computer that
 * paired a second time under the same name, before pairing knew an install
 * key). A one-time repair, never run by the app:
 *
 * - `findDuplicateComputers` lists an account's active computers that look the
 *   same (same name and platform), with what each holds, so a person chooses.
 * - `mergeComputers` moves the retiring computer's chats, and its computer
 *   Super agent, to the kept computer, then removes the retiring computer.
 *   It is a DRY RUN unless `dryRun: false`. Nothing is deleted: a duplicate
 *   Super agent with no history is archived. Two Super agents of one project
 *   that both hold history stop the whole merge (a person decides which to
 *   keep); then nothing changes at all.
 */

export type ComputerGroup = {
	readonly name: string;
	readonly platform: string | null;
	readonly computers: readonly {
		readonly id: string;
		readonly createdAt: string;
		readonly lastSeenAt: string | null;
		readonly chats: number;
	}[];
};

export type MergePlan = {
	readonly dryRun: boolean;
	readonly applied: boolean;
	readonly keepDeviceId: string;
	readonly retireDeviceId: string;
	/** Chats that move to the kept computer. */
	readonly moved: readonly string[];
	/** Empty duplicate Super agents archived (never deleted). */
	readonly archived: readonly string[];
	/** Projects whose two Super agents both hold history: nothing is merged until a person chooses. */
	readonly conflicts: readonly {
		readonly project: string;
		readonly chats: readonly string[];
	}[];
};

type ChatRow = {
	id: string;
	project_id: string | null;
	chat_role: string | null;
	items_rev: number;
	archived: boolean;
};

export async function findDuplicateComputers(
	userId: string,
): Promise<ComputerGroup[]> {
	const rows = await database().query<{
		id: string;
		name: string;
		platform: string | null;
		created_at: Date | string;
		last_seen_at: Date | string | null;
		chats: number;
	}>(
		`select d.id, d.name, d.platform, d.created_at, d.last_seen_at,
		   (select count(*)::int from agent_session s where s.device_id=d.id) as chats
		 from local_device d where d.user_id=$1 and d.revoked_at is null
		 order by d.created_at`,
		[userId],
	);
	const groups = new Map<string, ComputerGroup["computers"][number][]>();
	for (const row of rows.rows) {
		const key = `${row.name}\u0000${row.platform ?? ""}`;
		const list = groups.get(key) ?? [];
		list.push({
			id: row.id,
			createdAt: new Date(row.created_at).toISOString(),
			lastSeenAt: row.last_seen_at
				? new Date(row.last_seen_at).toISOString()
				: null,
			chats: row.chats,
		});
		groups.set(key, list);
	}
	return [...groups.entries()]
		.filter(([, computers]) => computers.length > 1)
		.map(([key, computers]) => {
			const [name = "", platform = ""] = key.split("\u0000");
			return { name, platform: platform || null, computers };
		});
}

export async function mergeComputers(
	userId: string,
	input: {
		readonly keepDeviceId: string;
		readonly retireDeviceId: string;
		readonly dryRun?: boolean;
	},
): Promise<MergePlan> {
	const dryRun = input.dryRun !== false;
	if (input.keepDeviceId === input.retireDeviceId)
		throw new Error("The computer to keep and the one to remove are the same.");
	const client = await database().connect();
	try {
		await client.query("begin");
		const both = await client.query<{ id: string }>(
			`select id from local_device where user_id=$1 and id = any($2::uuid[]) and revoked_at is null for update`,
			[userId, [input.keepDeviceId, input.retireDeviceId]],
		);
		if (both.rows.length !== 2)
			throw new Error(
				"Both computers must be active computers of this account.",
			);
		const chats = await client.query<ChatRow>(
			`select id, project_id, chat_role, items_rev, archived_at is not null as archived
			 from agent_session where user_id=$1 and device_id=any($2::uuid[]) and device_id is not null`,
			[userId, [input.keepDeviceId, input.retireDeviceId]],
		);
		const onKeep = await client.query<{ id: string; device_id: string }>(
			"select id, device_id from agent_session where user_id=$1 and device_id=$2",
			[userId, input.keepDeviceId],
		);
		const keepIds = new Set(onKeep.rows.map((row) => row.id));
		const live = (row: ChatRow) => row.chat_role === "y2" && !row.archived;
		const byProject = new Map<string, { keep?: ChatRow; old?: ChatRow }>();
		for (const row of chats.rows.filter(live)) {
			const entry = byProject.get(row.project_id ?? "") ?? {};
			if (keepIds.has(row.id)) entry.keep = row;
			else entry.old = row;
			byProject.set(row.project_id ?? "", entry);
		}
		const archived: string[] = [];
		const conflicts: MergePlan["conflicts"][number][] = [];
		for (const [project, { keep, old }] of byProject) {
			if (!keep || !old) continue;
			// The empty one is the duplicate; both with history is a person's call.
			if (old.items_rev === 0) archived.push(old.id);
			else if (keep.items_rev === 0) archived.push(keep.id);
			else conflicts.push({ project, chats: [old.id, keep.id] });
		}
		const retiring = chats.rows
			.filter((row) => !keepIds.has(row.id) && !archived.includes(row.id))
			.map((row) => row.id);
		const plan = (applied: boolean): MergePlan => ({
			dryRun,
			applied,
			keepDeviceId: input.keepDeviceId,
			retireDeviceId: input.retireDeviceId,
			moved: retiring,
			archived,
			conflicts,
		});
		if (dryRun || conflicts.length) {
			await client.query("rollback");
			return plan(false);
		}
		if (archived.length)
			await client.query(
				"update agent_session set archived_at=now() where user_id=$1 and id=any($2::uuid[])",
				[userId, archived],
			);
		// An archived duplicate on the retiring computer leaves with it: it is
		// no longer one of that computer's live chats either.
		await client.query(
			"update agent_session set device_id=$3 where user_id=$1 and device_id=$2",
			[userId, input.retireDeviceId, input.keepDeviceId],
		);
		await client.query(
			"update local_device set revoked_at=now() where id=$2 and user_id=$1 and revoked_at is null",
			[userId, input.retireDeviceId],
		);
		await client.query("commit");
		return plan(true);
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}
