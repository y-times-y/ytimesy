import type { WorkspaceHostSlot } from "#/domain/workspace-host-protocol";
import { database } from "./database";

/**
 * The workspace_host table: which enrolled EC2 instance holds which tunnel
 * slot. A row is live while not released or revoked; a live row silent for
 * 2 minutes is released when another host needs a slot.
 */
export type WorkspaceHostClaim =
	| {
			readonly kind: "claimed";
			readonly hostId: string;
			readonly slot: number;
			readonly hostname: string;
	  }
	| { readonly kind: "full" }
	| { readonly kind: "revoked" };

export type WorkspaceHostHeartbeat = {
	readonly capacity: number;
	readonly freeSlots: number;
	readonly version: string;
};

const SILENT = "interval '2 minutes'";
const LIVE = "released_at is null and revoked_at is null";
const UNIQUE_VIOLATION = "23505";
const CLAIM_ATTEMPTS = 3;

type ClaimedRow = { id: string; slot: number; hostname: string };
const claimed = (row: ClaimedRow): WorkspaceHostClaim => ({
	kind: "claimed",
	hostId: row.id,
	slot: row.slot,
	hostname: row.hostname,
});

async function instanceRevoked(instanceId: string) {
	const result = await database().query(
		`/* workspaceHostInstanceRevoked */ select 1 from workspace_host
		 where instance_id=$1 and revoked_at is not null limit 1`,
		[instanceId],
	);
	return result.rows.length > 0;
}

async function refreshedLiveRow(instanceId: string) {
	const result = await database().query<ClaimedRow>(
		`/* workspaceHostRefresh */ update workspace_host set last_seen_at=now()
		 where instance_id=$1 and ${LIVE} returning id, slot, hostname`,
		[instanceId],
	);
	return result.rows[0];
}

async function releaseSilentHosts() {
	await database().query(
		`/* workspaceHostReleaseSilent */ update workspace_host set released_at=now()
		 where ${LIVE} and last_seen_at < now() - ${SILENT}`,
	);
}

async function insertIntoLowestFreeSlot(
	instanceId: string,
	slots: readonly WorkspaceHostSlot[],
) {
	const result = await database().query<ClaimedRow>(
		`/* workspaceHostClaimSlot */ insert into workspace_host (slot, instance_id, hostname)
		 select offered.slot, $1, offered.hostname
		 from unnest($2::int[], $3::text[]) as offered(slot, hostname)
		 where not exists (
		   select 1 from workspace_host held where held.slot=offered.slot
		   and held.released_at is null and held.revoked_at is null
		 )
		 order by offered.slot limit 1
		 returning id, slot, hostname`,
		[
			instanceId,
			slots.map(({ slot }) => slot),
			slots.map(({ hostname }) => hostname),
		],
	);
	return result.rows[0];
}

/**
 * The instance's live slot (the same one when it enrolls again), else the
 * lowest free one. Two instances racing for one slot: the loser retries.
 */
export async function claimWorkspaceHostSlot(
	instanceId: string,
	slots: readonly WorkspaceHostSlot[],
): Promise<WorkspaceHostClaim> {
	if (await instanceRevoked(instanceId)) return { kind: "revoked" };
	const own = await refreshedLiveRow(instanceId);
	if (own) return claimed(own);
	await releaseSilentHosts();
	for (let attempt = 1; ; attempt++) {
		try {
			const row = await insertIntoLowestFreeSlot(instanceId, slots);
			return row ? claimed(row) : { kind: "full" };
		} catch (error) {
			const code = (error as { code?: unknown } | null)?.code;
			if (code !== UNIQUE_VIOLATION || attempt >= CLAIM_ATTEMPTS) throw error;
		}
	}
}

/** Whether this enrollment signature is new (and now used up). */
export async function consumeWorkspaceHostEnrollment(
	digest: string,
	expiresAt: Date,
) {
	await database().query(
		`/* workspaceHostEnrollmentPrune */ delete from workspace_host_enrollment where expires_at < now()`,
	);
	const result = await database().query(
		`/* workspaceHostEnrollmentConsume */ insert into workspace_host_enrollment (digest, expires_at)
		 values ($1, $2) on conflict (digest) do nothing returning 1`,
		[digest, expiresAt.toISOString()],
	);
	return result.rows.length > 0;
}

/** What the live fleet holds, as a heartbeat answers it: hosts heard in the last 2 minutes. */
export type WorkspaceFleetTotals = {
	readonly hosts: number;
	readonly capacity: number;
	readonly freeSlots: number;
};

/**
 * False when the host no longer holds its slot (released or revoked): it must enroll again.
 * Otherwise the fleet's totals, so each host can see whether the fleet as a whole is running out
 * of room (scale out) or has plenty (an empty host may retire itself).
 */
export async function recordWorkspaceHostHeartbeat(
	hostId: string,
	heartbeat: WorkspaceHostHeartbeat,
	/** The slot's current hostname: a host enrolled under an older name is reached at the new one. */
	hostname?: string,
): Promise<false | WorkspaceFleetTotals> {
	const result = await database().query(
		`/* workspaceHostHeartbeat */ update workspace_host
		 set last_seen_at=now(), capacity=$2, free_slots=$3, version=$4,
		     hostname=coalesce($5, hostname)
		 where id=$1 and ${LIVE} returning 1`,
		[
			hostId,
			heartbeat.capacity,
			heartbeat.freeSlots,
			heartbeat.version,
			hostname ?? null,
		],
	);
	if (result.rows.length === 0) return false;
	const totals = await database().query<{
		hosts: number;
		capacity: number;
		free: number;
	}>(
		`/* workspaceFleetTotals */ select count(*)::int as hosts,
		   coalesce(sum(capacity),0)::int as capacity, coalesce(sum(free_slots),0)::int as free
		 from workspace_host
		 where ${LIVE} and capacity is not null and last_seen_at >= now() - ${SILENT}`,
	);
	const row = totals.rows[0];
	return {
		hosts: row?.hosts ?? 1,
		capacity: row?.capacity ?? heartbeat.capacity,
		freeSlots: row?.free ?? heartbeat.freeSlots,
	};
}

export async function workspaceHostActive(hostId: string) {
	const result = await database().query(
		`/* workspaceHostActive */ select 1 from workspace_host where id=$1 and ${LIVE}`,
		[hostId],
	);
	return result.rows.length > 0;
}

/** The base URLs of hosts that have sent a heartbeat in the last 2 minutes. */
export async function liveWorkspaceHostUrls() {
	const result = await database().query<{ hostname: string }>(
		`/* liveWorkspaceHosts */ select hostname from workspace_host
		 where ${LIVE} and capacity is not null and last_seen_at >= now() - ${SILENT}
		 order by slot`,
	);
	return result.rows.map(({ hostname }) => `https://${hostname}`);
}
