import { FreestyleApiError } from "freestyle";
import { refusalIsNotAboutTheMachine } from "#/domain/machine-replacement";
import { PLATFORM_LIMITS } from "#/domain/platform-limits";
import { redactSecrets } from "#/domain/redact-secrets";
import { namesPassingCondition } from "#/domain/turn-interruption";
import {
	isTransientProviderFailure,
	PROVIDER_UNAVAILABLE_MESSAGE,
} from "./provider-retry";

/**
 * What a failed machine operation means for a retry:
 * - transient: a provider 5xx/timeout or a connection that never answered;
 * - rate-limited: the provider's 429;
 * - conflict: a slug-keyed create met a VM an earlier (possibly interrupted,
 *   possibly still running) attempt is making;
 * - busy: our own per-VM usage lease is held, e.g. by an attempt a Durable
 *   Object restart killed (the lease outlives it by up to 90 s);
 * - stuck: the provider never reported the VM running (or it stopped while
 *   starting); a fresh start request may succeed, so it is repeated once;
 * - not-found: the VM or snapshot is gone;
 * - quota: the account's VM or compute allowance;
 * - permanent: anything else (a refusal, a bad request, our own config).
 */
export type MachineFailureKind =
	| "transient"
	| "rate-limited"
	| "conflict"
	| "busy"
	| "stuck"
	| "not-found"
	| "quota"
	| "permanent";

const NOT_RUNNING_IN_TIME =
	/did not become running|stopped before it became running/i;
/**
 * The VM's own host cannot run it: its guest never answers a command, or the
 * host is full ("server is at capacity", a 429 for that VM). A new VM lands
 * on another host, so these count toward replacing it.
 */
const HOST_CANNOT_RUN_VM =
	/started but is not answering|server is at capacity|INFRASTRUCTURE_OVERLOADED|start capacity queue/i;
/** The provider's start queue gave up on this VM (2026-11-28: 126 hits, starts recovered only after minutes). */
const START_QUEUE_OVERLOAD = /INFRASTRUCTURE_OVERLOADED|start capacity queue/i;
const LEASE_BUSY = /another operation is updating this machine/i;
const QUOTA =
	/LIMIT_EXCEEDED|limit of \d+ VMs|at its VM limit|allowance for vcpu_time|memory_time has been used|compute allowance|workspace storage is nearly full|your workspaces are busy/i;

function chain(error: unknown): unknown[] {
	const seen: unknown[] = [];
	let current = error;
	while (current && seen.length < 6 && !seen.includes(current)) {
		seen.push(current);
		const record = current as {
			providerError?: unknown;
			cause?: unknown;
			error?: unknown;
			lastError?: unknown;
		};
		current =
			record.providerError ?? record.lastError ?? record.cause ?? record.error;
	}
	return seen;
}

export function machineFailureKind(error: unknown): MachineFailureKind {
	const links = chain(error);
	for (const link of links)
		if (link instanceof FreestyleApiError) {
			if (link.status === 429) return "rate-limited";
			if (
				link.status === 409 &&
				/already in use|already exists/i.test(link.message)
			)
				return "conflict";
			if (link.status === 404 || link.code === "NOT_FOUND") return "not-found";
		}
	const text = links
		.map((link) => (link instanceof Error ? link.message : ""))
		.join(" ");
	if (QUOTA.test(text)) return "quota";
	if (LEASE_BUSY.test(text)) return "busy";
	if (NOT_RUNNING_IN_TIME.test(text)) return "stuck";
	if (isTransientProviderFailure(error)) return "transient";
	return "permanent";
}

/** What a machine or snapshot that is not there, or that our spending check cannot size, says. */
const CERTAIN_REFUSAL =
	/not found|NOT_FOUND|\b404\b|does not exist|cannot be verified before spending/i;

/**
 * A machine start refused for a reason that waiting does not change, so the
 * turn does not repeat it for the whole window (CERTAIN_START_ATTEMPTS).
 * Only refusals known to be certain: any other error keeps the long retry.
 */
export function certainStartRefusal(error: unknown): boolean {
	const links = chain(error);
	const text = links
		.map((link) =>
			link instanceof Error
				? `${link.message} ${(link as { detail?: unknown }).detail ?? ""}`
				: "",
		)
		.join(" ");
	const fromTheMachine = links.some(
		(link) =>
			link instanceof FreestyleApiError ||
			(link instanceof Error &&
				(link.name === "WorkspaceProvisionError" ||
					(link as { _tag?: unknown })._tag === "WorkspaceProvisionError" ||
					/cannot be verified before spending/i.test(link.message))),
	);
	return (
		fromTheMachine &&
		CERTAIN_REFUSAL.test(text) &&
		!namesPassingCondition(text) &&
		!isTransientProviderFailure(error)
	);
}

const BUDGET_SPENT =
	/total runtime budget|maxRunTotalSeconds|runtime budget is (?:spent|used up)/i;

/**
 * The VM has used its whole runtime budget, so every start of it is refused.
 * The refusal is certain and permanent for that VM (a new one has a fresh
 * budget), so it is replaced at once rather than after a failure streak.
 */
export function machineBudgetSpent(error: unknown): boolean {
	return chain(error).some((link) => {
		const detail =
			link && typeof link === "object"
				? String((link as { detail?: unknown }).detail ?? "")
				: "";
		return BUDGET_SPENT.test(
			`${link instanceof Error ? link.message : ""} ${detail}`,
		);
	});
}

/**
 * Evidence, read from the VM's own data after a start that never ran, that
 * its runtime cap is used up (the provider then accepts the start and never
 * reports it running, so the error alone says only "did not become running").
 * Returns text machineBudgetSpent recognises, or undefined.
 */
export function spentBudgetEvidence(data: {
	readonly state?: string | null;
	readonly totalRunSeconds?: number | null;
	readonly maxRunTotalSeconds?: number | null;
}): string | undefined {
	if (data.totalRunSeconds == null || data.maxRunTotalSeconds == null) return;
	if (data.state === "running") return;
	return data.totalRunSeconds >= data.maxRunTotalSeconds
		? `runtime budget is spent (${Math.floor(data.totalRunSeconds)} of ${data.maxRunTotalSeconds} s)`
		: undefined;
}

/**
 * A failed start of an existing VM that is the VM's own (the provider never
 * brought it up: a 5xx/timeout, "did not become running"), not our account's
 * (capacity, usage allowance, quota, auth) and not a gone VM. Works on the
 * wrapped WorkspaceProvisionError too: its message is the public one, its
 * `detail` carries the raw provider failure.
 */
export function machineStartUnstartable(error: unknown): boolean {
	const detail =
		error && typeof error === "object"
			? String((error as { detail?: unknown }).detail ?? "")
			: "";
	const text = `${error instanceof Error ? error.message : ""} ${detail}`;
	if (refusalIsNotAboutTheMachine(text) || QUOTA.test(text)) return false;
	const kind = machineFailureKind(error);
	if (kind === "stuck" || kind === "transient") return true;
	return (
		text.includes(PROVIDER_UNAVAILABLE_MESSAGE) ||
		NOT_RUNNING_IN_TIME.test(text) ||
		// 2026-11-16: a chat stuck on "isn't responding" for hours, its VM's
		// host full, because neither failure counted and it was never replaced.
		HOST_CANNOT_RUN_VM.test(text) ||
		// Any other provider-reported failure of the VM's own start (a 400/409/
		// 410/422 body or a 5xx): a new VM may succeed. Auth and quota never.
		/FreestyleApiError (?:4(?:00|09|10|22)|5\d\d)|PROVIDER_TIMEOUT/.test(detail)
	);
}

/** Kinds a machine start waits out and repeats rather than surface. */
export function machineFailureRetryable(kind: MachineFailureKind) {
	return (
		kind === "transient" ||
		kind === "rate-limited" ||
		kind === "conflict" ||
		kind === "busy" ||
		kind === "stuck"
	);
}

/** Freestyle's x-request-id of recent failed responses, by method and path (bounded). */
const failedRequestIds = new Map<string, string>();
const FAILED_REQUEST_IDS_KEPT = 200;
/** Retry-After (ms) the provider sent with its latest 429, by path. */
const retryAfterMs = new Map<string, number>();

function requestKey(path: string) {
	return path.split("?")[0] ?? path;
}

/**
 * Wraps the provider transport so a failed response's x-request-id can be
 * named in the failure log (the SDK's error does not carry it).
 */
export function requestIdRecordingFetch(transport: typeof fetch): typeof fetch {
	return async (request, init) => {
		const response = await transport(request, init);
		if (!response.ok && response.status !== 202) {
			const id = response.headers.get("x-request-id");
			const retryAfter = Number(response.headers.get("retry-after"));
			if (
				response.status === 429 &&
				Number.isFinite(retryAfter) &&
				retryAfter > 0
			) {
				const url = new URL(
					request instanceof Request ? request.url : String(request),
				);
				if (retryAfterMs.size > FAILED_REQUEST_IDS_KEPT) retryAfterMs.clear();
				retryAfterMs.set(requestKey(url.pathname), retryAfter * 1000);
			}
			if (id) {
				const url = new URL(
					request instanceof Request ? request.url : String(request),
				);
				failedRequestIds.delete(requestKey(url.pathname));
				failedRequestIds.set(requestKey(url.pathname), id);
				if (failedRequestIds.size > FAILED_REQUEST_IDS_KEPT) {
					const oldest = failedRequestIds.keys().next().value;
					if (oldest !== undefined) failedRequestIds.delete(oldest);
				}
			}
		}
		return response;
	};
}

/**
 * The raw failure, every link of its chain, for the owner's logs and the
 * turn's stored cause: names, provider status/code/path and messages, with
 * tokens and credentials removed. Never shown as the user's message.
 */
export function machineFailureDetail(error: unknown): string {
	const parts = chain(error).map((link) => {
		if (link instanceof FreestyleApiError)
			return `FreestyleApiError ${link.status} ${link.code}${link.path ? ` ${link.path}` : ""}: ${link.message}`;
		if (link instanceof Error) {
			const tag = (link as { _tag?: unknown })._tag;
			return `${typeof tag === "string" ? tag : link.name}: ${link.message}`;
		}
		return typeof link === "string" ? link : (JSON.stringify(link) ?? "");
	});
	return redactSecrets(
		parts.filter((part, index) => parts.indexOf(part) === index).join(" <- "),
		600,
	);
}

function freestyleRequestId(error: unknown) {
	for (const link of chain(error))
		if (link instanceof FreestyleApiError && link.path)
			return failedRequestIds.get(requestKey(link.path));
	return undefined;
}

/**
 * Logs one failed machine operation with what the owner needs to know why:
 * the operation, slug and VM, the failure kind, the provider's request id and
 * the raw (redacted) error. Called on every attempt, retried or not.
 */
export function logMachineFailure(input: {
	readonly operation: string;
	readonly error: unknown;
	readonly slug?: string;
	readonly vmId?: string;
	readonly attempt?: number;
	readonly willRetry?: boolean;
}) {
	console.warn("Machine operation failed", {
		operation: input.operation,
		slug: input.slug,
		vmId: input.vmId,
		attempt: input.attempt,
		willRetry: input.willRetry ?? false,
		kind: machineFailureKind(input.error),
		freestyleRequestId: freestyleRequestId(input.error),
		detail: machineFailureDetail(input.error),
	});
}

const MAX_STUCK_REPEATS = 1;
const RATE_LIMIT_DELAY_CAP_MS = 60_000;

/**
 * How long to wait after a provider limit: the backoff step with up to 50%
 * jitter (several chats hitting the limit together must not retry in step),
 * or the provider's Retry-After when it sent a longer one, capped at a minute.
 */
export function rateLimitDelayMs(
	baseMs: number,
	retryAfter: number | undefined,
	random: () => number = Math.random,
): number {
	const jittered = baseMs * (1 + random() * 0.5);
	return Math.min(Math.max(jittered, retryAfter ?? 0), RATE_LIMIT_DELAY_CAP_MS);
}

/**
 * Wait after a provider-capacity 429: the host is full, so every chat that
 * hit it is waiting for the same thing. At least 5 s, then up to double that
 * again as jitter so they do not return together, or the provider's
 * Retry-After when longer; capped at a minute.
 */
export function capacityDelayMs(
	baseMs: number,
	retryAfter: number | undefined,
	random: () => number = Math.random,
): number {
	const jittered = Math.max(baseMs, 5_000) * (1 + random());
	return Math.min(Math.max(jittered, retryAfter ?? 0), RATE_LIMIT_DELAY_CAP_MS);
}

export type MachineRateLimitHit = {
	readonly operation: string;
	readonly slug?: string;
	readonly attempt: number;
	readonly status?: number;
	readonly retryAfterMs?: number;
	/** Which provider limit answered, read from the error text (see rateLimitClass). */
	readonly limit?: RateLimitClass;
	/** The provider's own code and message (see rateLimitReason), so an unclassified hit still says what it was. */
	readonly reason?: string;
};

export type RateLimitClass =
	| "running-vm-cap"
	| "storage"
	| "compute-allowance"
	| "provider-capacity"
	| "unspecified";

/**
 * The provider's own code and message from a failure's detail, without the route or any ids:
 * "FreestyleApiError 429 LIMIT_EXCEEDED /v5/vms: Account resource limit exceeded" reads
 * "LIMIT_EXCEEDED: Account resource limit exceeded". Other text is its first 80 characters with long ids hidden.
 * It labels interruption rows (2026-12-05: 1,296 hits were all "unspecified" with no way to tell the cause).
 */
export function rateLimitReason(detail: string): string {
	const parsed =
		/FreestyleApiError\s+\d{3}\s+([A-Z][A-Z0-9_]+)\s+\S+:\s*(.+)$/s.exec(
			detail,
		);
	const text = parsed ? `${parsed[1]}: ${parsed[2]}` : detail;
	return text
		.replace(/\s+/g, " ")
		.replace(/[0-9a-f-]{16,}/gi, "<id>")
		.trim()
		.slice(0, 100);
}

/**
 * Which Freestyle account limit a 429 LIMIT_EXCEEDED was (docs/limits.md 2a):
 * the cap on VMs running at once (40 on Hobby), the storage cap, or the
 * vCPU/memory time allowance. Before 2026-11-27 only the log line held it.
 */
export function rateLimitClass(detail: string): RateLimitClass {
	// Not an account limit: the provider's hosts are full ("server is at
	// capacity; try again shortly", 429 TOO_MANY_REQUESTS, 2026-11-26; and
	// "infrastructure overloaded: VM start capacity queue wait expired", 429
	// INFRASTRUCTURE_OVERLOADED on /start, all 126 hits of 2026-11-28).
	if (
		/at capacity|try again shortly|INFRASTRUCTURE_OVERLOADED|infrastructure overloaded|start capacity queue/i.test(
			detail,
		)
	)
		return "provider-capacity";
	if (/limit of \d+ VMs|at its VM limit|concurrent|running VMs?/i.test(detail))
		return "running-vm-cap";
	if (/storage/i.test(detail)) return "storage";
	if (/allowance|vcpu_time|memory_time/i.test(detail))
		return "compute-allowance";
	return "unspecified";
}

/**
 * At most this many machine starts run at once in one isolate; a burst (a
 * fork, writer subagents, a build) queues behind it instead of tripping the
 * provider's account limit together. A start waits at most
 * MACHINE_START_SLOT_WAIT_MS for a slot, then goes anyway (never a deadlock).
 */
export const MAX_CONCURRENT_MACHINE_STARTS = 4;
const MACHINE_START_SLOT_WAIT_MS = 60_000;
const startWaiters: Array<() => void> = [];
let startsRunning = 0;

export async function withMachineStartSlot<T>(
	run: () => Promise<T>,
	max = MAX_CONCURRENT_MACHINE_STARTS,
	waitMs = MACHINE_START_SLOT_WAIT_MS,
): Promise<T> {
	if (startsRunning >= max) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				const at = startWaiters.indexOf(release);
				if (at >= 0) startWaiters.splice(at, 1);
				resolve();
			}, waitMs);
			const release = () => {
				clearTimeout(timer);
				resolve();
			};
			startWaiters.push(release);
		});
	}
	startsRunning++;
	try {
		return await run();
	} finally {
		startsRunning--;
		startWaiters.shift()?.();
	}
}

function rateLimitedRetryAfter(error: unknown): number | undefined {
	for (const link of chain(error))
		if (link instanceof FreestyleApiError && link.path)
			return retryAfterMs.get(requestKey(link.path));
	return undefined;
}

/**
 * Backoff for a machine start that met a passing condition: about 90 s in
 * all, which outlasts the usage lease (90 s) an attempt killed by a Durable
 * Object restart leaves behind.
 */
export const MACHINE_START_RETRY_DELAYS_MS = [
	1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000,
] as const;

/**
 * What a refusal says about the running cap: the provider named it, or it is
 * an account resource limit that names none. The only such text captured so
 * far ("Account resource limit exceeded", LIMIT_EXCEEDED) was the disk cap,
 * so that one needs the fleet reading to confirm it.
 */
export type RunningCapEvidence = "provider-named" | "account-limit";

const ACCOUNT_RESOURCE_LIMIT = /LIMIT_EXCEEDED|resource limit/i;

export function runningCapEvidence(
	limit: RateLimitClass,
	detail: string,
): RunningCapEvidence | null {
	if (limit === "running-vm-cap") return "provider-named";
	if (limit === "unspecified" && ACCOUNT_RESOURCE_LIMIT.test(detail))
		return "account-limit";
	return null;
}

/**
 * Frees running slots after the provider refused a start, maybe at its
 * running cap; resolves to how many machines it paused.
 */
export type MakeRoom = (evidence: RunningCapEvidence) => Promise<number>;

/**
 * One make-room pass per interval for every start that shares the returned
 * gate (one gate per isolate); a start inside the interval gets 0 and backs
 * off as before.
 */
export function makeRoomAtMostEvery(
	intervalMs: number,
	now: () => number = Date.now,
): (pass: () => Promise<number>) => Promise<number> {
	let lastPassAt = Number.NEGATIVE_INFINITY;
	return async (pass) => {
		if (now() - lastPassAt < intervalMs) return 0;
		lastPassAt = now();
		return pass();
	};
}

/**
 * How many machines a make-room pass paused; 0 when it failed or outlasted
 * PLATFORM_LIMITS.makeRoomTimeoutSeconds (bookkeeping never blocks the start).
 */
async function pausedToMakeRoom(
	makeRoom: MakeRoom,
	evidence: RunningCapEvidence,
	context: { readonly operation: string; readonly slug?: string },
): Promise<number> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const paused = await Promise.race([
			makeRoom(evidence),
			new Promise<number>((resolve) => {
				timer = setTimeout(
					() => resolve(0),
					PLATFORM_LIMITS.makeRoomTimeoutSeconds * 1_000,
				);
			}),
		]);
		console.info("machine.make_room", { ...context, evidence, paused });
		return paused;
	} catch (error) {
		console.warn("Make room failed; the start backs off as before.", {
			...context,
			detail: machineFailureDetail(error),
		});
		return 0;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Runs a start the caller made safe to repeat (slug-keyed: a repeat finds and
 * resumes what an earlier, possibly interrupted, attempt made) until it
 * succeeds, waiting out transient provider errors, rate limits, a slug
 * another attempt is still creating and a held usage lease. A permanent
 * failure, or one that outlasts the backoff, propagates. Every failed
 * attempt is logged with its raw (redacted) cause. A refusal that may be the
 * provider's running cap (runningCapEvidence) first asks `makeRoom` (once per
 * attempt); when it paused a machine the start is retried without waiting.
 */
export async function resumableMachineStart<T>(
	operation: () => Promise<T>,
	context: {
		readonly operation: string;
		readonly slug?: string;
		readonly vmId?: string;
	},
	delaysMs: readonly number[] = MACHINE_START_RETRY_DELAYS_MS,
	wait: (ms: number) => Promise<void> = (ms) =>
		new Promise((resolve) => setTimeout(resolve, ms)),
	onRateLimited?: (hit: MachineRateLimitHit) => void,
	makeRoom?: MakeRoom,
	options: {
		/**
		 * The caller can place this machine elsewhere: a create refused at the
		 * running cap (after one make-room pass freed nothing) is thrown at
		 * once instead of repeated against the same full account.
		 */
		readonly giveUpAtRunningCap?: boolean;
	} = {},
): Promise<T> {
	let stuckRepeats = 0;
	for (let attempt = 0; ; attempt++) {
		try {
			return await withMachineStartSlot(operation);
		} catch (error) {
			const kind = machineFailureKind(error);
			// A machine that stayed stuck gets one more start, not the full
			// backoff: each try already waited about a minute.
			const stuckExhausted =
				kind === "stuck" && stuckRepeats >= MAX_STUCK_REPEATS;
			const willRetry =
				attempt < delaysMs.length &&
				machineFailureRetryable(kind) &&
				!stuckExhausted;
			if (kind === "stuck" && willRetry) stuckRepeats++;
			logMachineFailure({ ...context, error, attempt: attempt + 1, willRetry });
			let delay = delaysMs[attempt] ?? 0;
			if (kind === "rate-limited") {
				const retryAfter = rateLimitedRetryAfter(error);
				const limit = rateLimitClass(machineFailureDetail(error));
				// One email-free line and one monitoring row per hit, whether or
				// not the user ever sees anything.
				console.warn("machine.rate_limited", {
					operation: context.operation,
					slug: context.slug,
					attempt: attempt + 1,
					retryAfterMs: retryAfter,
					limit,
					willRetry,
					detail: machineFailureDetail(error),
				});
				try {
					onRateLimited?.({
						operation: context.operation,
						slug: context.slug,
						attempt: attempt + 1,
						retryAfterMs: retryAfter,
						limit,
						reason: rateLimitReason(machineFailureDetail(error)),
					});
				} catch {
					// Bookkeeping never blocks the start.
				}
				delay =
					limit === "provider-capacity"
						? capacityDelayMs(delay, retryAfter)
						: rateLimitDelayMs(delay, retryAfter);
				const evidence = runningCapEvidence(limit, machineFailureDetail(error));
				if (evidence && (willRetry || options.giveUpAtRunningCap)) {
					const paused = makeRoom
						? await pausedToMakeRoom(makeRoom, evidence, context)
						: 0;
					if (paused > 0) delay = 0;
					else if (options.giveUpAtRunningCap) throw error;
				}
			}
			if (!willRetry) throw error;
			await wait(delay);
		}
	}
}

/**
 * Freestyle refused a machine create at its running cap (429 LIMIT_EXCEEDED /
 * the named VM limit). Works on the wrapped WorkspaceProvisionError too: its
 * `detail` carries the raw provider failure.
 */
export function freestyleRunningCapRefusal(error: unknown): boolean {
	if (machineFailureKind(error) === "rate-limited")
		return (
			runningCapEvidence(
				rateLimitClass(machineFailureDetail(error)),
				machineFailureDetail(error),
			) !== null
		);
	const detail =
		error && typeof error === "object"
			? String((error as { detail?: unknown }).detail ?? "")
			: "";
	return (
		/FreestyleApiError 429/.test(detail) &&
		runningCapEvidence(rateLimitClass(detail), detail) !== null
	);
}

/** Whether a failed start was the provider's start queue giving up (a new VM may land on a freer host). */
export function machineStartOverloaded(error: unknown): boolean {
	const detail =
		error && typeof error === "object"
			? String((error as { detail?: unknown }).detail ?? "")
			: "";
	return START_QUEUE_OVERLOAD.test(
		`${error instanceof Error ? error.message : ""} ${detail}`,
	);
}
