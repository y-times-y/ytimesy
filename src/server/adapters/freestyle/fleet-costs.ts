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
