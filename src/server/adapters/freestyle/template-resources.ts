import type { VmResources } from "freestyle";
import { database } from "../database";

type Queryable = {
	query(
		sql: string,
		values: unknown[],
	): Promise<{ rows: { resources?: unknown }[] }>;
};

const usable = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * The size a project's template snapshot starts at, saved with the project
 * (workspace.template_resources). The snapshot itself does not say, and the
 * machine it was taken of expires: with the size saved nothing needs that
 * machine again. Null when it was never saved, or belongs to an older snapshot.
 */
export async function savedTemplateResources(
	snapshotId: string,
	db: Queryable = database() as unknown as Queryable,
): Promise<VmResources | null> {
	const { rows } = await db.query(
		`select template_resources as resources from workspace
		 where template_snapshot_id=$1 and template_resources->>'snapshotId'=$1 limit 1`,
		[snapshotId],
	);
	const saved = rows[0]?.resources as Partial<VmResources> | undefined;
	if (!saved || ![saved.cpu, saved.memory, saved.storage].every(usable))
		return null;
	return {
		cpu: saved.cpu,
		memory: saved.memory,
		storage: saved.storage,
	} as VmResources;
}

/** Saves a template snapshot's size on the project that starts from it. */
export async function saveTemplateResources(
	snapshotId: string,
	resources: VmResources,
	db: Queryable = database() as unknown as Queryable,
): Promise<void> {
	const { cpu, memory, storage } = resources;
	if (![cpu, memory, storage].every(usable)) return;
	await db.query(
		`update workspace set template_resources=$2::jsonb where template_snapshot_id=$1`,
		[snapshotId, JSON.stringify({ snapshotId, cpu, memory, storage })],
	);
}
