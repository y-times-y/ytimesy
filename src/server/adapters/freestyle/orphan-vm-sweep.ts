import type { Freestyle } from "freestyle";
import { database } from "../database";
import { WORKSPACE_METADATA_PURPOSE } from "./product-vm";
import { sessionSlugMatch, uuidSlugMatch } from "./slug-sql";

/** A machine younger than this may belong to a create that is still landing. */
export const ORPHAN_MIN_AGE_MS = 20 * 60_000;
/** The most machines one pass deletes; the rest wait for the next pass. */
export const ORPHAN_DELETE_CAP = 10;

/** How long a chat that has no machine recorded yet may still adopt a machine by its slug. */
export const ORPHAN_ADOPTION_WINDOW_HOURS = 24;

/** On unless YTIMESY_ORPHAN_VM_SWEEP=off. */
export function orphanVmSweepEnabled(env: NodeJS.ProcessEnv = process.env) {
	return env.YTIMESY_ORPHAN_VM_SWEEP?.trim().toLowerCase() !== "off";
}

type ListedVm = {
	readonly id: string;
	readonly slug?: string | null;
	readonly createdAt?: string | null;
	readonly metadata?: Record<string, string> | null;
};

/**
 * True when a database row still points at the machine (a chat, a project
 * template, a build, a retention hold), or at its slug while it can still be
 * adopted by it: a template workspace with no machine recorded, a chat with a
 * turn in flight, or a chat with no machine recorded touched in the last
 * ORPHAN_ADOPTION_WINDOW_HOURS (its next turn finds the machine by slug; an
 * empty draft's copy is removed by the prewarm sweep after 10 minutes).
 * A usage-admission row is NOT an owner: it outlives the chat and the
 * machine, so counting it made every machine look owned. Asked again for each
 * candidate, right before its delete.
 */
export async function vmHasOwner(vm: { id: string; slug?: string | null }) {
	const slug = vm.slug ?? "";
	const result = await database().query<{ owned: boolean }>(
		`select (
		   exists(select 1 from agent_session where provider_ref=$1)
		   or exists(select 1 from workspace where provider_ref=$1)
		   or exists(select 1 from environment_build where provider_ref=$1)
		   or exists(select 1 from workspace_retention where vm_id=$1)
		   or exists(select 1 from workspace w where ${uuidSlugMatch("$2", "ytimesy-ws-", "w.id")} and w.provider_ref is null)
		   or exists(select 1 from agent_session s where ${sessionSlugMatch("$2", "s.id")}
		     and (s.turn_status in ('running','queued') or s.status in ('running','queued')
		       or (s.provider_ref is null and s.updated_at > now() - make_interval(hours => ${ORPHAN_ADOPTION_WINDOW_HOURS}))))
		 ) as owned`,
		[vm.id, slug],
	);
	return result.rows[0]?.owned !== false;
}

async function listAllVms(client: Freestyle) {
	const vms: ListedVm[] = [];
	for (let offset = 0; offset < 10_000; offset += 100) {
		const page = await client.vms.list({ limit: 100, offset });
		vms.push(...(page.vms as unknown as ListedVm[]));
		if (offset + page.vms.length >= page.totalCount) return vms;
		if (!page.vms.length) break;
	}
	throw new Error("Fleet inventory could not be completed.");
}

/**
 * Deletes machines that nothing owns: made by a turn that then failed or was
 * cancelled before its id was recorded. Only product chat machines (by their
 * purpose tag) that are older than ORPHAN_MIN_AGE_MS and that no row refers to
 * are candidates; each is checked against the database again just before its
 * delete, and at most ORPHAN_DELETE_CAP go per pass. Logs counts only.
 */
export async function sweepOrphanVms(
	client: Freestyle,
	options: {
		now?: number;
		hasOwner?: (vm: { id: string; slug?: string | null }) => Promise<boolean>;
		env?: NodeJS.ProcessEnv;
	} = {},
) {
	const counts = { listed: 0, candidates: 0, deleted: 0, skipped: 0 };
	if (!orphanVmSweepEnabled(options.env)) return counts;
	const now = options.now ?? Date.now();
	const hasOwner = options.hasOwner ?? vmHasOwner;
	const vms = await listAllVms(client);
	counts.listed = vms.length;
	const candidates = vms.filter((vm) => {
		if (vm.metadata?.purpose !== WORKSPACE_METADATA_PURPOSE) return false;
		const created = Date.parse(vm.createdAt ?? "");
		return Number.isFinite(created) && now - created >= ORPHAN_MIN_AGE_MS;
	});
	counts.candidates = candidates.length;
	for (const vm of candidates) {
		if (counts.deleted >= ORPHAN_DELETE_CAP) break;
		try {
			// Checked again now: a row may have appeared since the first look.
			if (await hasOwner(vm)) {
				counts.skipped += 1;
				continue;
			}
			await client.vms.ref(vm.id).delete();
			counts.deleted += 1;
		} catch {
			counts.skipped += 1;
		}
	}
	console.info("Orphan machine sweep.", counts);
	return counts;
}
