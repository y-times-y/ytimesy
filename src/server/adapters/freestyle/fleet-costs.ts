import type { Freestyle, VmData } from "freestyle";
import { fleetCostProjection } from "#/domain/infrastructure-costs";
import { storageUsage } from "#/domain/storage-retention";
import { database } from "../database";
import { storageQuotaGiB } from "./storage-retention";

/** Includes legacy disks and the worker; cannot infer snapshot/transfer charges or discounts. */
export async function observeFleetCosts(client: Freestyle) {
	const vms: VmData[] = [];
	for (let offset = 0; offset < 10_000; offset += 100) {
		const page = await client.vms.list({ limit: 100, offset });
		vms.push(...page.vms);
		if (offset + page.vms.length >= page.totalCount) break;
		if (!page.vms.length || offset === 9900)
			throw new Error("Fleet inventory could not be completed.");
	}
	const snapshots = await client.vms.snapshots.list({ limit: 1 });
	const projection = {
		runningByUser: await runningMachinesByUser(
			(vms as unknown as FleetVm[]).filter((vm) =>
				["starting", "running", "pausing"].includes(vm.state),
			),
		),
		usageByUser: await usageByUser(vms as unknown as FleetVm[]),
		...fleetCostProjection(vms, snapshots.totalCount),
		// Read by the creation guard (storage-guard.ts).
		storageFraction: storageUsage(vms, snapshots.totalCount, storageQuotaGiB())
			.fraction,
	};
	await database().query(
		"insert into infrastructure_fleet_observation(singleton,observed_at,projection) values(true,now(),$1) on conflict(singleton) do update set observed_at=excluded.observed_at,projection=excluded.projection",
		[JSON.stringify(projection)],
	);
	return projection;
}

/** Running machines, vCPU and memory per user (for the per-user running limits); a failed read means no limit this round. */
async function runningMachinesByUser(running: readonly FleetVm[]) {
	if (!running.length) return {};
	try {
		const result = await database().query<{
			user_id: string;
			provider_ref: string;
		}>(
			"select distinct user_id, provider_ref from agent_session where provider_ref = any($1::text[])",
			[running.map((vm) => vm.id)],
		);
		const byId = new Map(running.map((vm) => [vm.id, vm]));
		const usage = new Map<
			string,
			{ machines: number; vcpu: number; memoryGiB: number }
		>();
		for (const row of result.rows) {
			const vm = byId.get(row.provider_ref);
			if (!vm) continue;
			const entry = usage.get(row.user_id) ?? {
				machines: 0,
				vcpu: 0,
				memoryGiB: 0,
			};
			usage.set(row.user_id, entry);
			entry.machines += 1;
			entry.vcpu += vm.resources.cpu;
			entry.memoryGiB += vm.resources.memory / 1024;
		}
		return Object.fromEntries(usage);
	} catch {
		return {};
	}
}

type FleetVm = {
	readonly id: string;
	readonly state: string;
	readonly resources: {
		readonly cpu: number;
		readonly memory: number;
		readonly storage: number;
	};
};

type UserUsage = {
	running: number;
	saved: number;
	gib: number;
	vcpu: number;
	memoryGiB: number;
	sizes: Record<string, number>;
};

/** Running, saved, GiB, vCPU, memory and sizes per user (a hash of the id), for the daily digest. */
async function usageByUser(vms: readonly FleetVm[]) {
	try {
		const result = await database().query<{ u: string; provider_ref: string }>(
			"select distinct left(md5(user_id),8) u, provider_ref from agent_session where provider_ref = any($1::text[])",
			[vms.map((vm) => vm.id)],
		);
		const byId = new Map(vms.map((vm) => [vm.id, vm]));
		const usage = new Map<string, UserUsage>();
		for (const row of result.rows) {
			const vm = byId.get(row.provider_ref);
			if (!vm) continue;
			const entry = usage.get(row.u) ?? {
				running: 0,
				saved: 0,
				gib: 0,
				vcpu: 0,
				memoryGiB: 0,
				sizes: {},
			};
			usage.set(row.u, entry);
			const name = `${vm.resources.cpu}vCPU/${vm.resources.memory / 1024}GiB`;
			entry.sizes[name] = (entry.sizes[name] ?? 0) + 1;
			entry.saved += 1;
			entry.gib += vm.resources.storage / 1024;
			if (["starting", "running", "pausing"].includes(vm.state)) {
				entry.running += 1;
				entry.vcpu += vm.resources.cpu;
				entry.memoryGiB += vm.resources.memory / 1024;
			}
		}
		return Object.fromEntries(usage);
	} catch {
		return {};
	}
}

const ACTIVE_STATES = ["starting", "running", "pausing"] as const;

/**
 * Counts starting, running and pausing machines with one filtered list per
 * state (3 Freestyle calls; each state's list is far under the 100 page).
 * Counts every machine on the account, as the full observation's activeVms
 * does. Throws on a full page rather than undercount.
 */
export async function countActiveVms(client: Freestyle) {
	let total = 0;
	for (const state of ACTIVE_STATES) {
		const page = await client.vms.list({ state, limit: 100 });
		if (page.vms.length >= 100)
			throw new Error("Active machine count could not be completed.");
		total += page.vms.length;
	}
	return total;
}

/**
 * Refreshes only the running-machine count, every minute (observeFleetCosts
 * stays on 5 minutes). It merges two keys into the existing observation and
 * leaves observed_at alone, so the storage fraction and per-user usage never
 * look fresher than they are. With no observation row yet it writes nothing
 * (the full pass creates it). The count is a fresh read each time, never an
 * increment, so it cannot drift or go negative.
 */
export async function observeFleetRunningCount(
	client: Freestyle,
	write: (
		count: number,
		totalCount?: number,
	) => Promise<void> = writeRunningCount,
) {
	const count = await countActiveVms(client);
	const total = await countAllVms(client);
	await write(count, total);
	return count;
}

/**
 * Every machine on the account, running or paused: one list of one machine,
 * for its totalCount. Placement overflows to EC2 near the 200 machine cap. A
 * failed read gives undefined, so the running count still lands.
 */
export async function countAllVms(client: Freestyle) {
	try {
		const page = await client.vms.list({ limit: 1 });
		return Number.isSafeInteger(page.totalCount) ? page.totalCount : undefined;
	} catch {
		return undefined;
	}
}

async function writeRunningCount(count: number, totalCount?: number) {
	await database().query(
		"update infrastructure_fleet_observation set projection = projection || jsonb_build_object('runningCount', $1::int, 'runningCountAt', now()) || case when $2::int is null then '{}'::jsonb else jsonb_build_object('totalCount', $2::int) end where singleton",
		[count, totalCount ?? null],
	);
}
