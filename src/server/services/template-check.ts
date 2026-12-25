import { type Freestyle, FreestyleApiError, type VmResources } from "freestyle";
import { freestyleSnapshotId } from "#/domain/ec2-template";
import { database } from "../adapters/database";
import {
	savedTemplateResources,
	saveTemplateResources,
} from "../adapters/freestyle/template-resources";
import { requestTemplateRebuild } from "./template-rebuild";

/** A project whose cloud chats moved in this many days is rebuilt ahead of need; an older one when it is next used. */
export const TEMPLATE_CHECK_ACTIVE_DAYS = 30;
/** Rebuilds one check starts at most (each boots a machine); the rest wait for the next day. */
export const TEMPLATE_CHECK_MAX_REBUILDS = 5;

export type CheckedTemplate = {
	readonly workspaceId: string;
	readonly snapshotId: string;
	readonly active: boolean;
};

export type TemplateCheckDeps = {
	readonly templates: () => Promise<readonly CheckedTemplate[]>;
	readonly saved: (snapshotId: string) => Promise<VmResources | null>;
	readonly save: (snapshotId: string, resources: VmResources) => Promise<void>;
	/** The machine a snapshot was taken of; "gone" when the snapshot itself is not there. */
	readonly source: (snapshotId: string) => Promise<string | null | "gone">;
	/** A machine's size; null when it is gone. */
	readonly resources: (vmId: string) => Promise<VmResources | null>;
	readonly rebuild: (
		workspaceId: string,
	) => Promise<"requested" | "already-building">;
};

/**
 * Once a day, for every project with an environment: can a chat still start
 * from it? A size that was never saved is saved while its build machine is
 * there. A template nothing can start from is rebuilt before the person's next
 * chat needs it, not after that chat failed (production 2026-12-24). One
 * project's trouble never stops the others.
 */
export async function checkTemplates(deps: TemplateCheckDeps) {
	const result = {
		checked: 0,
		sizesSaved: 0,
		lost: 0,
		rebuilding: 0,
		failed: 0,
	};
	for (const template of await deps.templates()) {
		result.checked += 1;
		try {
			const source = await deps.source(template.snapshotId);
			if (source !== "gone") {
				if (await deps.saved(template.snapshotId)) continue;
				const resources = source ? await deps.resources(source) : null;
				if (resources) {
					await deps.save(template.snapshotId, resources);
					result.sizesSaved += 1;
					continue;
				}
			}
			result.lost += 1;
			if (!template.active || result.rebuilding >= TEMPLATE_CHECK_MAX_REBUILDS)
				continue;
			if ((await deps.rebuild(template.workspaceId)) === "requested")
				result.rebuilding += 1;
		} catch {
			result.failed += 1;
		}
	}
	console.info(JSON.stringify({ event: "template.check", ...result }));
	return result;
}

const orNull = async <T>(read: Promise<T>): Promise<T | null> => {
	try {
		return await read;
	} catch (error) {
		if (error instanceof FreestyleApiError && error.status === 404) return null;
		throw error;
	}
};

export function checkTemplatesLive(client: Freestyle) {
	return checkTemplates({
		templates: async () => {
			const { rows } = await database().query<{
				id: string;
				snapshot_id: string;
				active: boolean;
			}>(
				`select w.id, w.template_snapshot_id as snapshot_id,
				   exists (select 1 from agent_session s
				     where s.user_id=w.user_id and s.project_id=w.project_id
				       and s.updated_at > now() - ($1 * interval '1 day')) as active
				 from workspace w
				 where w.status='ready' and w.template_snapshot_id is not null
				 order by active desc, w.updated_at desc`,
				[TEMPLATE_CHECK_ACTIVE_DAYS],
			);
			return rows.flatMap((row) => {
				const snapshotId = freestyleSnapshotId(row.snapshot_id);
				return snapshotId
					? [{ workspaceId: row.id, snapshotId, active: row.active }]
					: [];
			});
		},
		saved: (snapshotId) => savedTemplateResources(snapshotId),
		save: (snapshotId, resources) =>
			saveTemplateResources(snapshotId, resources),
		source: async (snapshotId) => {
			const snapshot = await orNull(client.vms.snapshots.get(snapshotId));
			return snapshot ? (snapshot.sourceVmId ?? null) : "gone";
		},
		resources: async (vmId) =>
			(await orNull(client.vms.ref(vmId).data()))?.resources ?? null,
		rebuild: (workspaceId) =>
			requestTemplateRebuild({ workspaceId, sessionId: null }),
	});
}
