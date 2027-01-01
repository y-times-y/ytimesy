import { randomUUID } from "node:crypto";
import {
	type Freestyle,
	FreestyleApiError,
	type VmData,
	type VmResources,
} from "freestyle";
import type { PoolClient } from "pg";
import { MachineUsageLimitReached } from "#/domain/api-turn-failure";
import { effectiveMachineResources } from "#/domain/machine-size";
import { toolsSnapshotIdFromEnv } from "#/domain/workspace-boot-snapshot";
import { database } from "../database";
import {
	reserveInfrastructureUsage,
	settleInfrastructureUsage,
} from "../infrastructure-usage";
import { loadToolsSnapshotSetting } from "../product-settings";
import { consumeUserAction, refundUserAction } from "../user-action-rate";
import { machineBudgetSpent } from "./machine-failure";
import { CHEAP_BASE_RESOURCES, CHEAP_BASE_SNAPSHOT } from "./product-vm";
import { sessionSlugMatch, uuidSlugMatch } from "./slug-sql";
import { assertStorageHasRoom, assertUserMayStart } from "./storage-guard";
import { savedTemplateResources } from "./template-resources";
import {
	assertRetentionTouched,
	RETENTION_TOUCH_CTES,
	retentionTouchParams,
	workspaceRetentionEnabled,
} from "./workspace-retention";

type Vm = ReturnType<Freestyle["vms"]["ref"]>;
type Admission = {
	slug: string;
	vm_id: string | null;
	user_id: string;
	reservation_id: string;
	max_run_total_seconds: string;
	baseline_seconds: string;
	hourly_micro_usd: string;
	updated_at: Date | string;
};
const PROVIDER_STOP_BUFFER_SECONDS = 60;

export const INFRASTRUCTURE_CAP_SETTINGS = [
	"YTIMESY_USER_5H_MICRO_USD",
	"YTIMESY_USER_WEEKLY_MICRO_USD",
	"YTIMESY_FLEET_MONTHLY_MICRO_USD",
	"YTIMESY_FLEET_LIFETIME_MICRO_USD",
] as const;

/**
 * Whether VM runtime is metered against the per-user and fleet caps.
 * Production always meters (fails closed): the opt-in flag is ignored there,
 * and a production process without every cap refuses VM work instead of
 * running unmetered. Other environments opt in with
 * YTIMESY_INFRASTRUCTURE_ADMISSION=true.
 */
export function infrastructureAdmissionEnabled(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	if (env.YTIMESY_ENVIRONMENT === "production") {
		const missing = INFRASTRUCTURE_CAP_SETTINGS.filter(
			(name) => !env[name]?.trim(),
		);
		if (missing.length)
			throw new Error(
				`Production refuses VM work without usage caps: set ${missing.join(", ")}.`,
			);
		return true;
	}
	return env.YTIMESY_INFRASTRUCTURE_ADMISSION === "true";
}

export function computeHourlyMicroUsd(resources: VmResources) {
	if (
		![resources.cpu, resources.memory].every(
			(value) => Number.isFinite(value) && value > 0,
		)
	)
		throw new Error("Unknown VM resources.");
	return Math.ceil(resources.cpu * 40_320 + (resources.memory / 1024) * 12_900);
}

const OWNERS_SQL = `select user_id from workspace where ${uuidSlugMatch("$1", "ytimesy-ws-", "id")}
 union all select user_id from agent_session where ${sessionSlugMatch("$1")}
 union all select w.user_id from environment_build b join workspace w on w.id=b.workspace_id where ${uuidSlugMatch("$1", "ytimesy-build-", "b.id")}`;

type AdmissionContext = {
	/** The slug's owners; admission requires exactly one. */
	owners: string[];
	admission: Admission | undefined;
	retention: {
		phase: string | null;
		vmId: string | null;
		sessionVm: string | null;
	};
};

/**
 * Everything admission reads before deciding, in one round trip: the slug's
 * owner, its admission row and, for a resume, the workspace retention touch
 * (which ran first as its own statements before; it still commits even when
 * admission then refuses).
 */
async function admissionContext(
	client: PoolClient,
	slug: string,
	touch?: VmData,
): Promise<AdmissionContext> {
	// Without retention for this VM the statement never reads its table.
	const retention = touch ? retentionTouchParams(touch) : undefined;
	const touching = retention?.[4] === true;
	const result = await client.query<
		Partial<Admission> & {
			owners: string[] | null;
			retention_phase: string | null;
			retention_vm_id: string | null;
			retention_session_vm: string | null;
		}
	>(
		touching
			? `with ${RETENTION_TOUCH_CTES}
		 select (select array_agg(user_id) from (${OWNERS_SQL}) o) as owners,
		 (select phase from retention_prior) as retention_phase,(select vm_id from retention_prior) as retention_vm_id,
		 (select session_vm from retention_prior) as retention_session_vm,
		 a.* from (select 1) one left join infrastructure_vm_admission a on a.slug=$1`
			: `select (select array_agg(user_id) from (${OWNERS_SQL}) o) as owners,
		 null as retention_phase,null as retention_vm_id,null as retention_session_vm,
		 a.* from (select 1) one left join infrastructure_vm_admission a on a.slug=$1`,
		touching && retention ? retention : [slug],
	);
	const {
		owners,
		retention_phase,
		retention_vm_id,
		retention_session_vm,
		...row
	} = result.rows[0];
	return {
		owners: owners ?? [],
		admission: row.slug ? (row as Admission) : undefined,
		retention: {
			phase: retention_phase,
			vmId: retention_vm_id,
			sessionVm: retention_session_vm,
		},
	};
}

function verifiedOwner(context: AdmissionContext) {
	if (context.owners.length !== 1)
		throw new Error("VM usage owner could not be uniquely verified.");
	return context.owners[0];
}

/**
 * What a start or resume must do about a VM's lifetime runtime cap before the
 * provider is asked to run it. Freestyle answers any start of a VM whose
 * totalRunSeconds reached maxRunTotalSeconds with a 409, so a cap without
 * enough headroom must be extended (metered) or refused clearly (unmetered:
 * this deployment cannot charge for more runtime, so it must not raise it).
 * A settled (paused/stopped) VM needs room for the whole operation; a
 * running one is topped up separately as it runs.
 */
export function resumeCapDecision(input: {
	metered: boolean;
	settled: boolean;
	totalRunSeconds: number;
	capSeconds: number | null | undefined;
	requiredSeconds: number;
}): "keep" | "extend" | "spent" {
	const { capSeconds, totalRunSeconds } = input;
	if (capSeconds == null || capSeconds < 0)
		return input.metered ? "extend" : "keep";
	const headroom = input.settled ? input.requiredSeconds + 15 : 0;
	if (capSeconds - totalRunSeconds > headroom) return "keep";
	if (input.metered) return "extend";
	return totalRunSeconds >= capSeconds ? "spent" : "keep";
}

const LEASE_SECONDS = 90;
const LEASE_WAIT_MS = 20_000;

/**
 * Serializes admission per VM with an expiring lease row, not a session lock:
 * an edge invocation can die before unlocking, and a lease then simply expires.
 * Operations hold it only for a few provider reads/updates, well under the lease.
 * Fleet locks never span network calls.
 */
export async function lockedVm<T>(
	slug: string,
	operation: (client: PoolClient) => Promise<T>,
	options: { waitMs?: number; pollMs?: number } = {},
) {
	const client = await database().connect();
	const holder = randomUUID();
	let leased = false;
	let destroy = false;
	try {
		const deadline = Date.now() + (options.waitMs ?? LEASE_WAIT_MS);
		while (!leased) {
			const acquired = await client.query(
				`insert into infrastructure_vm_lease(slug,holder,expires_at)
				 values($1,$2,now()+make_interval(secs=>$3))
				 on conflict(slug) do update set holder=excluded.holder, expires_at=excluded.expires_at
				 where infrastructure_vm_lease.expires_at < now()
				 returning holder`,
				[slug, holder, LEASE_SECONDS],
			);
			leased = acquired.rows.length > 0;
			if (leased) break;
			if (Date.now() >= deadline)
				throw new Error(
					"Another operation is updating this machine's usage. Try again shortly.",
				);
			await new Promise((resolve) =>
				setTimeout(resolve, options.pollMs ?? 250),
			);
		}
		return await operation(client);
	} finally {
		try {
			if (leased)
				await client.query(
					"delete from infrastructure_vm_lease where slug=$1 and holder=$2",
					[slug, holder],
				);
		} catch {
			destroy = true;
		} finally {
			client.release(destroy);
		}
	}
}

/** What a hold has used: its machine's runtime since the hold's baseline, at its rate. */
function heldUsage(row: Admission, totalSeconds: number) {
	return Math.ceil(
		(Math.max(0, totalSeconds - Number(row.baseline_seconds)) *
			Number(row.hourly_micro_usd)) /
			3600,
	);
}

/** A resize without an answer never lands later than this. */
const LATE_RESIZE_MS = 10 * 60_000;

/** A running machine's total by the clock: the provider's counter may lag while it runs. */
function runningSeconds(row: Admission, now = Date.now()) {
	return (
		Number(row.baseline_seconds) +
		Math.max(0, Math.ceil((now - new Date(row.updated_at).getTime()) / 1000))
	);
}

const ADMISSION_COLUMNS =
	"slug,vm_id,user_id,reservation_id,max_run_total_seconds,baseline_seconds,hourly_micro_usd,updated_at";

/** The cap to run against, and the admission row as it now stands. */
async function admittedCap(
	slug: string,
	resources: VmResources,
	totalSeconds: number,
	client: PoolClient,
	vmId?: string,
	requestedSeconds = 300,
	settled = false,
	read?: AdmissionContext,
	options: {
		/**
		 * Buy a fresh hold even if the previous cap still covers the
		 * operation: a settled machine's resume re-checks the usage windows.
		 */
		renew?: boolean;
		/** The new cap must reach at least totalSeconds plus this. */
		minimumSeconds?: number;
		/** growAdmittedVm changes the machine's size itself: the hold goes to the new rate. */
		resizing?: boolean;
	} = {},
): Promise<{ cap: number; row: Admission }> {
	if (!Number.isFinite(totalSeconds) || totalSeconds < 0)
		throw new Error("VM runtime counter is unavailable.");
	const context = read ?? (await admissionContext(client, slug));
	const userId = verifiedOwner(context);
	const previous = context.admission;
	let hourlyMicroUsd = computeHourlyMicroUsd(resources);
	if (previous) {
		if (previous.vm_id && previous.vm_id !== vmId)
			throw new Error(
				"Workspace generation changed; the previous usage hold must be reconciled before recovery.",
			);
		if (previous.user_id !== userId)
			throw new Error("VM usage ownership changed.");
		const paidRate = Number(previous.hourly_micro_usd);
		// Larger than what is paid for, and not by growAdmittedVm.
		if (!options.resizing && paidRate < hourlyMicroUsd)
			throw new Error(
				"VM resources changed; its budget must be reconciled before resuming.",
			);
		// Paid for a growth that got no answer: it may still land for a while.
		if (
			!options.resizing &&
			paidRate > hourlyMicroUsd &&
			Date.now() - new Date(previous.updated_at).getTime() < LATE_RESIZE_MS
		)
			hourlyMicroUsd = paidRate;
		if (
			paidRate === hourlyMicroUsd &&
			!options.renew &&
			resumeCapDecision({
				metered: true,
				settled,
				totalRunSeconds: totalSeconds,
				capSeconds: Number(previous.max_run_total_seconds),
				// requestedSeconds is the operation's need plus its margin.
				requiredSeconds: Math.max(0, requestedSeconds - 15),
			}) === "keep"
		)
			return { cap: Number(previous.max_run_total_seconds), row: previous };
	}
	// The previous hold settles at its real usage in the new hold's
	// transaction: both commit, or neither does.
	const settlePrevious = previous
		? {
				id: previous.reservation_id,
				consumedMicroUsd: heldUsage(previous, totalSeconds),
			}
		: undefined;
	const holdFor = (runSeconds: number) =>
		Math.ceil(
			((runSeconds + PROVIDER_STOP_BUFFER_SECONDS) * hourlyMicroUsd) / 3600,
		);
	// The user's usage windows gate starting work; a running machine keeps
	// buying runtime so its turn finishes, but only up to the windows' hard
	// ceiling, which may shrink this hold (fleet caps still apply).
	const requested = Math.max(1, Math.min(3600, requestedSeconds));
	const id = randomUUID();
	const baseline = Math.floor(totalSeconds);
	const held = await reserveInfrastructureUsage(
		{
			id,
			userId,
			resourceKey: `vm:${slug}`,
			amountMicroUsd: holdFor(Math.max(requested, options.minimumSeconds ?? 0)),
			hourlyMicroUsd,
			minimumMicroUsd: holdFor(Math.max(1, options.minimumSeconds ?? 0)),
			// A known VM that is not paused or stopped is already running.
			continuing: vmId !== undefined && !settled,
			settlePrevious,
		},
		client,
	);
	const seconds = Math.min(
		Math.max(requested, options.minimumSeconds ?? 0),
		Math.floor((held * 3600) / hourlyMicroUsd) - PROVIDER_STOP_BUFFER_SECONDS,
	);
	// Persist BEFORE provider mutation. A failed create/update retains its hold and retries the same absolute cap.
	// A known VM binds a row that is unbound or already its own.
	const saved = await client.query<Admission>(
		`insert into infrastructure_vm_admission(slug,user_id,reservation_id,max_run_total_seconds,baseline_seconds,hourly_micro_usd,vm_id)
	 values($1,$2,$3,$4,$5,$6,$7) on conflict(slug) do update set reservation_id=$3,max_run_total_seconds=$4,baseline_seconds=$5,hourly_micro_usd=$6,updated_at=now(),
	 vm_id=case when $7::text is not null and (infrastructure_vm_admission.vm_id is null or infrastructure_vm_admission.vm_id=$7) then $7 else infrastructure_vm_admission.vm_id end
	 returning ${ADMISSION_COLUMNS}`,
		[
			slug,
			userId,
			id,
			baseline + seconds,
			baseline,
			hourlyMicroUsd,
			vmId ?? null,
		],
	);
	return { cap: baseline + seconds, row: saved.rows[0] };
}

/**
 * Admits a resume of the VM. With admission on, it answers with the VM's
 * record as read (or updated) under the admission's lease, so a caller that
 * finds it already running need not read it again; undefined otherwise.
 */
export async function admitVmResume(
	vm: Vm,
	data: VmData,
	requiredSeconds = 60,
): Promise<VmData | undefined> {
	if (!infrastructureAdmissionEnabled()) {
		// Starting a spent VM only earns the provider's 409; say why instead.
		if (
			data.totalRunSeconds != null &&
			resumeCapDecision({
				metered: false,
				settled: settledState(data.state),
				totalRunSeconds: data.totalRunSeconds,
				capSeconds: data.maxRunTotalSeconds,
				requiredSeconds,
			}) === "spent"
		) {
			console.warn(
				"VM runtime budget is spent and usage admission is disabled here; set YTIMESY_INFRASTRUCTURE_ADMISSION to extend it.",
			);
			throw new Error(
				"The machine's runtime budget is used up and this deployment cannot extend it.",
			);
		}
		return undefined;
	}
	if (!data.slug) throw new Error("VM usage identity is missing.");
	const slug = data.slug;
	return lockedVm(slug, async (client): Promise<VmData> => {
		let latest = await vm.data();
		const context = await admissionContext(client, slug, latest);
		assertRetentionTouched(context.retention, latest);
		if (latest.totalRunSeconds == null)
			throw new Error("VM runtime counter is unavailable.");
		let total: number = latest.totalRunSeconds;
		const requested = Math.max(300, requiredSeconds + 15);
		const settled = settledState(latest.state);
		const admit = (read: AdmissionContext, total: number, renew = false) =>
			admittedCap(
				slug,
				latest.resources,
				total,
				client,
				latest.id,
				requested,
				settled,
				read,
				renew
					? {
							renew,
							minimumSeconds: Math.max(
								0,
								Math.ceil((latest.maxRunTotalSeconds ?? 0) - Math.floor(total)),
							),
						}
					: {},
			);
		let admitted: { cap: number; row: Admission } | undefined;
		// A paused or stopped machine's hold settles at its real runtime and a
		// fresh one is bought (re-checking the usage windows), as
		// reconcilePausedVm then a new admission did. Done in one transaction
		// and one cap update when the new cap covers the provider's current
		// one: then the machine is never able to run past its paid runtime,
		// even if the update below fails. Otherwise (or on any refusal) the
		// cap is revoked first, exactly as before.
		const previous = context.admission;
		if (settled && previous?.vm_id === latest.id) {
			const providerCap = latest.maxRunTotalSeconds;
			if (
				typeof providerCap === "number" &&
				providerCap >= 0 &&
				providerCap - Math.floor(total) <= requested
			)
				admitted = await admit(context, total, true).catch(() => undefined);
			if (!admitted) {
				latest = await revokeAndSettlePaused(vm, client, latest, previous);
				// Confirmed unchanged by revokeAndSettlePaused.
				total = latest.totalRunSeconds ?? total;
				admitted = await admit(
					{
						...context,
						admission: {
							...previous,
							max_run_total_seconds: String(Math.floor(total)),
						},
					},
					total,
				);
			}
		} else admitted = await admit(context, total);
		let { cap, row } = admitted;
		if (settledState(latest.state) && cap - total < requiredSeconds + 15)
			throw new MachineUsageLimitReached();
		let runningUsage: number | undefined;
		if (latest.state === "running") {
			const elapsed = Math.max(
				0,
				Math.ceil((Date.now() - new Date(row.updated_at).getTime()) / 1000),
			);
			runningUsage = Number(row.baseline_seconds) + elapsed;
			const needed = runningUsage + requiredSeconds + 15;
			if (needed > cap) {
				const hourly = Number(row.hourly_micro_usd);
				const baseline = Number(row.baseline_seconds);
				const holdFor = (until: number) =>
					Math.ceil(
						((until - baseline + PROVIDER_STOP_BUFFER_SECONDS) * hourly) / 3600,
					);
				// A running machine extends only up to the windows' hard ceiling:
				// the top-up may shrink, but never below what this operation needs.
				const held = await reserveInfrastructureUsage(
					{
						id: row.reservation_id,
						userId: row.user_id,
						resourceKey: `vm:${data.slug}`,
						amountMicroUsd: holdFor(Math.max(cap + 300, needed)),
						hourlyMicroUsd: hourly,
						minimumMicroUsd: holdFor(needed),
					},
					client,
					"increase",
				);
				const target = Math.min(
					Math.max(cap + 300, needed),
					baseline +
						Math.floor((held * 3600) / hourly) -
						PROVIDER_STOP_BUFFER_SECONDS,
				);
				await client.query(
					"update infrastructure_vm_admission set max_run_total_seconds=$2 where slug=$1",
					[data.slug, target],
				);
				cap = target;
			}
		}
		if (
			latest.maxRunTotalSeconds !== cap ||
			latest.automaticRestart !== false
		) {
			// The update answers with the VM's record; only a record that does
			// not show the new cap is read again before refusing.
			const updated: VmData | undefined = await vm.update({
				maxRunTotalSeconds: cap,
				automaticRestart: false,
			});
			const confirmed =
				updated?.maxRunTotalSeconds === cap ? updated : await vm.data();
			if (confirmed.maxRunTotalSeconds !== cap)
				throw new Error("Provider did not confirm the execution budget.");
			latest = confirmed;
		}
		// Binding a row already bound to this VM would change nothing.
		if (row.vm_id !== latest.id)
			await client.query(
				"update infrastructure_vm_admission set vm_id=$2 where slug=$1 and (vm_id is null or vm_id=$2)",
				[data.slug, latest.id],
			);
		// A paused machine admitted here runs from its counter now: the Files
		// read or terminal that follows its start reuses this admission like a
		// running machine's (recentAdmissionCovers still needs it running).
		recentAdmissions.set(latest.id, {
			cap,
			usedSeconds: runningUsage ?? total,
			at: Date.now(),
		});
		return latest;
	});
}

/** Runtime a machine is given again when it grows: enough for the turn's next admission to top it up. */
const GROW_SECONDS = 300;

/**
 * Grows a VM in place under its admission's lease; `resize` runs once a hold
 * at the higher rate is saved, so a machine is never larger than what is
 * paid. The size is decided under the lease, so of two growths at once the
 * second starts from what the first left. When the resize is refused the hold goes back to the size it kept.
 */
export async function growAdmittedVm(
	vm: Vm,
	/** The new size for the machine as it is now, or null to leave it. */
	plan: (latest: VmData) => Promise<VmResources | null>,
	resize: (target: VmResources, latest: VmData) => Promise<void>,
) {
	if (!infrastructureAdmissionEnabled()) {
		const latest = await vm.data();
		const target = await plan(latest);
		return target ? resize(target, latest) : undefined;
	}
	const before = await vm.data();
	const slug = before.slug;
	if (!slug) throw new Error("VM usage identity is missing.");
	await lockedVm(slug, async (client) => {
		const latest = await vm.data();
		if (latest.totalRunSeconds == null)
			throw new Error("VM runtime counter is unavailable.");
		const target = await plan(latest);
		if (!target) return;
		const settled = settledState(latest.state);
		const readmit = async (resources: VmResources) => {
			const context = await admissionContext(client, slug);
			const row = context.admission;
			const total = Math.max(
				latest.totalRunSeconds ?? 0,
				row && !settled ? runningSeconds(row) : 0,
			);
			const { cap } = await admittedCap(
				slug,
				resources,
				total,
				client,
				latest.id,
				GROW_SECONDS,
				settled,
				context,
				// Never below what the machine may run now, so it is never past its hold.
				{
					renew: true,
					resizing: true,
					minimumSeconds: settled
						? 0
						: Math.max(
								0,
								Math.ceil((latest.maxRunTotalSeconds ?? 0) - Math.floor(total)),
							),
				},
			);
			const updated: VmData | undefined = await vm.update({
				maxRunTotalSeconds: cap,
				automaticRestart: false,
			});
			if ((updated ?? (await vm.data())).maxRunTotalSeconds !== cap)
				throw new Error("Provider did not confirm the execution budget.");
			if (!settled)
				recentAdmissions.set(latest.id, {
					cap,
					usedSeconds: total,
					at: Date.now(),
				});
		};
		await readmit(target);
		try {
			await resize(target, latest);
		} catch (error) {
			// Refused for certain: nothing changed. An unanswered resize may
			// still land, so the higher hold stays until the next admission.
			if (
				error instanceof FreestyleApiError &&
				error.status >= 400 &&
				error.status < 500
			)
				await readmit((await vm.data()).resources).catch(() =>
					console.warn("A refused resize kept its higher usage hold.", {
						vmId: latest.id,
					}),
				);
			throw error;
		}
	});
}

/**
 * Starts a VM that was just admitted. The admission's cap can still be gone
 * by the time the provider acts on the start (a slow start lets the
 * reconcile sweep revoke it, see START_GRACE_SECONDS), and the provider then
 * refuses with "used its total runtime budget". That refusal is about our own
 * bookkeeping, not the user's allowance, so the VM is admitted again (which
 * extends the cap or refuses with the real usage reason) and started once
 * more instead of failing the turn.
 */
export async function startAdmittedVm(
	vm: Pick<Vm, "id" | "start" | "data">,
	requiredSeconds = 60,
	admit: (
		vm: Vm,
		data: VmData,
		requiredSeconds: number,
	) => Promise<unknown> = admitVmResume,
) {
	try {
		await vm.start();
	} catch (error) {
		if (!machineBudgetSpent(error) || !infrastructureAdmissionEnabled())
			throw error;
		console.warn(
			JSON.stringify({ event: "vm.start_budget_readmitted", vmId: vm.id }),
		);
		await admit(vm as Vm, await vm.data(), requiredSeconds);
		await vm.start();
	}
}

/** A full admission of a running VM is reused for this long by later guest operations. */
const ADMISSION_REUSE_MS = 60_000;
const recentAdmissions = new Map<
	string,
	{ cap: number; usedSeconds: number; at: number }
>();

/**
 * True when a full admission of this running VM in the last minute already
 * covers an operation needing requiredSeconds: re-running it would find the
 * same cap, extend nothing and only repeat its reads. The runtime estimate
 * grows by wall time since that admission (as admission's own estimate does),
 * and the provider must still report the same cap, no automatic restart and a
 * running machine; anything else takes the full path.
 */
export function recentAdmissionCovers(
	data: Pick<
		VmData,
		| "id"
		| "state"
		| "maxRunTotalSeconds"
		| "automaticRestart"
		| "totalRunSeconds"
	>,
	requiredSeconds: number,
	now = Date.now(),
) {
	if (!infrastructureAdmissionEnabled()) return false;
	const admitted = recentAdmissions.get(data.id);
	if (!admitted) return false;
	if (now - admitted.at > ADMISSION_REUSE_MS || now < admitted.at) {
		recentAdmissions.delete(data.id);
		return false;
	}
	if (
		data.state !== "running" ||
		data.maxRunTotalSeconds !== admitted.cap ||
		data.automaticRestart !== false
	)
		return false;
	const used = Math.max(
		admitted.usedSeconds + Math.ceil((now - admitted.at) / 1000),
		data.totalRunSeconds ?? Number.POSITIVE_INFINITY,
	);
	return used + requiredSeconds + 15 <= admitted.cap;
}

/** Test seam: the next operation on any VM runs full admission. */
export function forgetRecentAdmission() {
	recentAdmissions.clear();
}

/**
 * The base image, and the shared tools image built on it by
 * scripts/build-tools-snapshot.ts (which deletes its builder VM, so there is
 * no source VM to read resources from), boot at the base size.
 */
async function isBaseSizedImage(snapshotId: string) {
	if (snapshotId === CHEAP_BASE_SNAPSHOT) return true;
	const tools =
		toolsSnapshotIdFromEnv(process.env) ??
		(await loadToolsSnapshotSetting().catch(() => undefined));
	return snapshotId === tools;
}

export async function admitVmCreate(
	client: Freestyle,
	slug: string,
	snapshotId: string,
	create: (
		cap?: number,
		/** Records the machine's id the moment it exists, before any step that can fail. */
		record?: (vmId: string) => Promise<void>,
	) => Promise<string>,
	requestedSeconds = 300,
	requestedResources?: VmResources,
) {
	if (!infrastructureAdmissionEnabled()) return create();
	const bootsBaseResources = await isBaseSizedImage(snapshotId);
	// The snapshot's resources are provider reads that do not need the VM's
	// lock: they run while it is taken, and are used under it as before.
	const sourceRead = bootsBaseResources
		? undefined
		: settle(
				client.vms.snapshots.get(snapshotId).then(async (snapshot) => ({
					snapshot,
					source: snapshot.sourceVmId
						? await settle(
								client.vms
									.ref(snapshot.sourceVmId)
									.data()
									.then((data) => data.resources),
							)
						: undefined,
				})),
			);
	let owner: string | undefined;
	const cap = await lockedVm(slug, async (connection) => {
		const prior = await connection.query<Admission>(
			"select * from infrastructure_vm_admission where slug=$1",
			[slug],
		);
		if (prior.rows[0]?.vm_id) {
			try {
				await client.vms.ref(prior.rows[0].vm_id).data();
				throw new Error(
					"Workspace generation changed; the previous VM still exists.",
				);
			} catch (error) {
				if (!(error instanceof FreestyleApiError && error.status === 404))
					throw error;
				// Its uncertain historical hold survives. A replacement must buy a separate runtime cap.
				await connection.query(
					"delete from infrastructure_vm_admission where slug=$1",
					[slug],
				);
			}
		}
		let resources: VmResources;
		// A project's template keeps its size with the project: the machine it
		// was built on expires, and is asked only when no size was saved.
		const saved = bootsBaseResources
			? null
			: await savedTemplateResources(snapshotId, connection);
		if (saved) resources = saved;
		else if (bootsBaseResources || !sourceRead)
			resources = { ...CHEAP_BASE_RESOURCES };
		else {
			const { snapshot, source } = unsettle(await sourceRead);
			if (!snapshot.sourceVmId || !source)
				throw new Error(
					"Snapshot resources cannot be verified before spending.",
				);
			try {
				resources = unsettle(source);
			} catch (error) {
				if (
					!(error instanceof FreestyleApiError && error.status === 404) ||
					!workspaceRetentionEnabled()
				)
					throw error;
				const retained = await connection.query<{ resources: VmResources }>(
					"select resources from workspace_retention where slug=$1 and snapshot_id=$2 and vm_id=$3 and phase in ('retained','restoring') and verified_at is not null and expires_at > now()",
					[slug, snapshotId, snapshot.sourceVmId],
				);
				if (snapshot.public || !retained.rows[0])
					throw new Error(
						"Owned snapshot resources cannot be verified before spending.",
					);
				resources = retained.rows[0].resources;
			}
		}
		// Every new machine counts against its owner's creation limit.
		const context = await admissionContext(connection, slug);
		owner = verifiedOwner(context);
		// Before the hourly count is spent: a held-back create costs nothing.
		await assertStorageHasRoom();
		await assertUserMayStart(owner);
		await consumeUserAction(owner, "vm-create", connection);
		const admitted = await admittedCap(
			slug,
			requestedResources
				? effectiveMachineResources(resources, requestedResources)
				: resources,
			0,
			connection,
			undefined,
			requestedSeconds,
			false,
			context,
		);
		return admitted.cap;
	});
	let vmId: string;
	try {
		let recorded: string | null = null;
		vmId = await create(cap, async (id) => {
			// A replacement for a machine this same create deleted may take its place.
			await database().query(
				"update infrastructure_vm_admission set vm_id=$2 where slug=$1 and (vm_id is null or vm_id=$3)",
				[slug, id, recorded],
			);
			recorded = id;
		});
	} catch (error) {
		// A refused or failed create is retried by the caller: it must not
		// spend the owner's hourly count each time (2026-11-25: four chats
		// retrying a provider limit used all 60 and were then refused by us).
		if (owner) await refundUserAction(owner, "vm-create");
		throw error;
	}
	await database().query(
		"update infrastructure_vm_admission set vm_id=$2 where slug=$1 and vm_id is null",
		[slug, vmId],
	);
	return vmId;
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** A read started early whose failure is only reported where it is used. */
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
	return promise.then(
		(value) => ({ ok: true, value }),
		(error) => ({ ok: false, error }),
	);
}
function unsettle<T>(settled: Settled<T>): T {
	if (!settled.ok) throw settled.error;
	return settled.value;
}

/**
 * How long a fresh admission is left alone by the reconcile sweep. It was
 * bought for a start that may still be in flight, and the provider reports
 * the VM paused until that start lands: on 2026-11-19 a start took 93 s, the
 * minute sweep revoked the new cap to the runtime already used meanwhile, and
 * the start then failed with "used its total runtime budget of 188s (188s
 * used)". Leaving it costs only a hold settled a few minutes later.
 */
export const START_GRACE_SECONDS = 300;

/** Revoke future prepaid execution before refunding unused runtime. An uncertain provider response retains its hold. */
export async function reconcilePausedVm(vm: Vm, now = Date.now()) {
	if (!infrastructureAdmissionEnabled()) return;
	const data = await vm.data();
	if (!data.slug || !settledState(data.state) || data.totalRunSeconds == null)
		return;
	await lockedVm(data.slug, async (client) => {
		const result = await client.query<Admission>(
			"select * from infrastructure_vm_admission where slug=$1",
			[data.slug],
		);
		const row = result.rows[0];
		if (!row || row.vm_id !== data.id) return;
		if (now - new Date(row.updated_at).getTime() < START_GRACE_SECONDS * 1000)
			return;
		const current = await vm.data();
		if (!settledState(current.state) || current.totalRunSeconds == null) return;
		await revokeAndSettlePaused(vm, client, current, row);
	});
}

/**
 * Under the VM's lease: caps a settled VM at the runtime it has used,
 * confirms that, then settles its hold at that usage. Returns the confirmed
 * provider state.
 */
async function revokeAndSettlePaused(
	vm: Vm,
	client: PoolClient,
	current: VmData,
	row: Admission,
) {
	if (current.totalRunSeconds == null)
		throw new Error("VM runtime counter is unavailable.");
	const cap = Math.floor(current.totalRunSeconds);
	await vm.update({ maxRunTotalSeconds: cap, automaticRestart: false });
	const confirmed = await vm.data();
	if (
		!settledState(confirmed.state) ||
		confirmed.maxRunTotalSeconds !== cap ||
		confirmed.totalRunSeconds !== current.totalRunSeconds
	)
		throw new Error("Paused usage reconciliation could not be confirmed.");
	await client.query(
		"update infrastructure_vm_admission set max_run_total_seconds=$2 where slug=$1",
		[row.slug, cap],
	);
	await settleInfrastructureUsage(
		{
			id: row.reservation_id,
			userId: row.user_id,
			consumedMicroUsd: heldUsage(row, current.totalRunSeconds),
		},
		client,
	);
	return confirmed;
}

/** A paused or stopped VM accrues no runtime, so its hold can be settled. */
function settledState(state: string | null | undefined) {
	return state === "paused" || state === "stopped";
}

/**
 * A VM deleted before its hold was settled (normal deletion pauses, and so
 * settles, first) has no runtime left to read: its prepaid hold becomes usage,
 * so deleting a VM can never turn into free compute.
 */
async function settleDeletedVm(vmId: string) {
	const row = (
		await database().query<{
			reservation_id: string;
			user_id: string;
			reserved_micro_usd: string;
		}>(
			`select a.reservation_id,a.user_id,r.reserved_micro_usd from infrastructure_vm_admission a
			 join infrastructure_usage_reservation r on r.id=a.reservation_id
			 where a.vm_id=$1 and r.consumed_micro_usd is null`,
			[vmId],
		)
	).rows[0];
	if (!row) return;
	await settleInfrastructureUsage({
		id: row.reservation_id,
		userId: row.user_id,
		consumedMicroUsd: Number(row.reserved_micro_usd),
	});
}

export async function reconcileInfrastructureVms(
	client: Freestyle,
	now = Date.now(),
) {
	if (!infrastructureAdmissionEnabled()) return;
	const result = await database().query<{ vm_id: string }>(
		`select a.vm_id from infrastructure_vm_admission a join infrastructure_usage_reservation r on r.id=a.reservation_id where a.vm_id is not null and r.consumed_micro_usd is null order by a.updated_at limit 20`,
	);
	for (const row of result.rows) {
		try {
			const vm = client.vms.ref(row.vm_id);
			const data = await vm.data();
			if (
				data.state === "running" &&
				data.lastNetworkActivity &&
				Date.now() - new Date(data.lastNetworkActivity).getTime() < 60_000
			)
				await admitVmResume(vm, data, 120);
			else await reconcilePausedVm(vm, now);
		} catch (error) {
			if (error instanceof FreestyleApiError && error.status === 404) {
				await settleDeletedVm(row.vm_id).catch(() =>
					console.warn("Deleted VM usage could not be settled yet."),
				);
				continue;
			}
			console.warn(
				"VM usage reconciliation deferred; its reservation remains protected.",
			);
		}
	}
}
