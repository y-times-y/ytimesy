import type { z } from "zod";
import { readBoundedRequestBody } from "../../domain/bounded-request-body";
import { WorkspaceId } from "../../domain/ids";
import type { TurnBoxGrant } from "../../domain/turn-box-grant";
import { TURN_BOX_MAX_BODY_BYTES } from "../../domain/turn-box-protocol";
import {
	TURN_BOX_VM_PATHS,
	TURN_BOX_VM_PREFIX,
	type VmErrorBody,
	type VmPlanResponse,
	vmEnsureRequest,
	vmEnsureResponse,
	vmOpRequest,
	vmOpResponse,
	vmPauseRequest,
	vmPauseResponse,
	vmPlanRequest,
	vmPlanResponse,
} from "../../domain/turn-box-vm-protocol";
import { CERTAIN_START_REFUSAL } from "../../domain/turn-interruption";
import {
	DISK_FULL_MESSAGE,
	DISK_FULL_REFUSAL,
	isWorkspaceDiskFull,
} from "../../domain/workspace-disk";
import type { ApiTurn } from "../adapters/api-turns";
import {
	certainStartRefusal,
	freestyleRunningCapRefusal,
} from "../adapters/freestyle/machine-failure";
import { freestyleStorageRefusal } from "../adapters/freestyle/storage-guard";
import {
	type BoxToolIdentityStore,
	type ClaudeBoxToolGrant,
	grantClaudeBoxTools,
	releaseClaudeBoxToolIdentity,
} from "../services/claude-box-tool-grant";
import { turnTiming, withTurnTimingMarks } from "../services/turn-timing";
import {
	type WakingNotice,
	wakingNoticeWatch,
} from "../services/waking-notice";
import type { WorkspaceMachines } from "../services/workspace-machines";

/**
 * The edge half of `vm/*` (docs/turn-runner-boxes.md, "Workspace tools from a
 * box"). The edge holds the Freestyle account key (inside `machines`); the box
 * gets, per turn, one Freestyle identity that may only run commands on the
 * chat's VM as its default Linux user (the phase 2a identity,
 * claude-box-tool-grant.ts), and asks the edge here for everything that needs
 * the account key. Nothing in a response carries the account key: every body
 * is parsed through a strict schema before it is sent.
 */
type BoxPreparationPhase =
	| "workspaceBound"
	| "checkoutPrepared"
	| "baselinesSet";

export interface TurnBoxVmOps {
	/**
	 * The chat's workspace is started or resumed (existing admission-free
	 * preparation: bind, resume, replace a lost VM, checkout setup) and its VM
	 * id returned. Throws when the VM cannot start. `onRunning` is told the
	 * VM once it runs, before its checkout is prepared.
	 */
	prepare(
		turn: ApiTurn,
		hooks?: {
			/** The commit `plan` reported, so the checkout lands on exactly it. */
			readonly pinnedBase?: string;
			readonly onRunning?: (vm: string) => void;
			readonly onPhase?: (phase: BoxPreparationPhase) => void;
			/** The chat already has a machine: `notice` tells viewers while it is slow to be usable. */
			readonly onExistingMachine?: (notice: WakingNotice) => void;
		},
	): Promise<string>;
	/**
	 * A new chat's plan, with no VM involved (see TURN_BOX_VM_PATHS.plan): the commit its checkout
	 * will hold, the repository path and the hook file at that commit. All null for a chat that
	 * already has a machine.
	 */
	plan(turn: ApiTurn): Promise<VmPlanResponse>;
	/** The VM the chat is bound to now, without starting it; null: none. */
	currentVm(turn: ApiTurn): Promise<string | null>;
	/**
	 * Usage windows, Freestyle usage and the compute budget, as a user-started
	 * turn is admitted. `ok: false` answers 429 with the user-facing message.
	 */
	admit(turn: ApiTurn): Promise<
		| { ok: true }
		| {
				ok: false;
				reason: "usage-window" | "freestyle-usage" | "budget";
				message: string;
		  }
	>;
	/** The project has runtime secrets (their values must be redacted from output). */
	hasRuntimeSecrets(turn: ApiTurn): Promise<boolean>;
	/** The account-key machines. Never leaves the edge. */
	readonly machines: WorkspaceMachines;
	/** The turn's identity record (api_turn.box_tool_identity). */
	identityStore(turn: ApiTurn): BoxToolIdentityStore;
	/** One pause check, as the thinking pause makes it (attemptThinkingPause). */
	pause(
		turn: ApiTurn,
		vm: string,
		facts: { toolsRunning: number; quietSince: number },
	): Promise<"paused" | "skipped" | "overtaken">;
	/**
	 * Writes the chat's project secrets file (env file, runtime names) onto the
	 * VM with the account-key machines, as the Durable Object's step does. The
	 * values never leave the edge; the box asks for the write and learns
	 * nothing.
	 */
	writeSecrets(turn: ApiTurn, vm: string): Promise<void>;
}

/** What the vm routes need of the stage-1 deps (a subset of TurnBoxEdgeDeps). */
export type TurnBoxVmRouteDeps = {
	readonly boxUsers: ReadonlySet<string>;
	readonly ops: {
		boxActive(boxId: string): Promise<boolean>;
		loadOwned(grant: TurnBoxGrant): Promise<ApiTurn | null>;
		/** loadOwned without the messages and items: every vm route needs only who the turn is. */
		loadOwnedIdentity?(grant: TurnBoxGrant): Promise<ApiTurn | null>;
		cancelRequested(turn: ApiTurn): Promise<boolean>;
		/** Queues the turn again for its chat's Durable Object (turn-box-routes.ts). */
		handToObject?(turn: ApiTurn): Promise<void>;
	};
	readonly vm: TurnBoxVmOps;
	readonly log?: (message: string, detail: Record<string, unknown>) => void;
};

export function isTurnBoxVmPath(path: string) {
	return path.startsWith(TURN_BOX_VM_PREFIX);
}

const RELEASE_PATH = TURN_BOX_VM_PATHS.release;
const failureText = (error: unknown) =>
	error instanceof Error ? error.message.slice(0, 200) : "unknown";

function reply(body: unknown, status = 200) {
	return Response.json(body, { status });
}
function refuse(
	error: VmErrorBody["error"],
	status: number,
	extra: Omit<VmErrorBody, "error"> = {},
) {
	return reply({ error, ...extra } satisfies VmErrorBody, status);
}

async function readJson(request: Request): Promise<unknown> {
	try {
		const text = await readBoundedRequestBody(request, TURN_BOX_MAX_BODY_BYTES);
		return text ? JSON.parse(text) : {};
	} catch (error) {
		return error instanceof SyntaxError ? null : undefined;
	}
}

/**
 * Deletes the turn's scoped identity (turn end, Stop, lease loss that this
 * lease still owns). Never throws; a failed delete is left for the sweep
 * (sweepClaudeBoxToolIdentities, run by the cron).
 */
export async function releaseTurnBoxVmIdentity(
	vm: Pick<TurnBoxVmOps, "machines" | "identityStore"> | undefined,
	turn: ApiTurn,
): Promise<void> {
	if (!vm) return;
	await releaseClaudeBoxToolIdentity({
		machines: vm.machines,
		store: vm.identityStore(turn),
	});
}

/**
 * Routes one verified-grant request to a `vm/*` endpoint. Order of checks:
 * POST, the user is enabled for boxes, the turn runs under exactly the
 * grant's lease for the grant's user and chat (409 lease-lost), the box is
 * not revoked, Stop was not requested (the identity is deleted then).
 */
export async function routeTurnBoxVm(
	request: Request,
	grant: TurnBoxGrant,
	deps: TurnBoxVmRouteDeps,
): Promise<Response> {
	const path = new URL(request.url).pathname;
	const paths = new Set<string>(Object.values(TURN_BOX_VM_PATHS));
	const drop = () => request.body?.cancel().catch(() => undefined);
	if (!paths.has(path) || request.method !== "POST") {
		await drop();
		return new Response(null, { status: 404 });
	}
	if (!(deps.boxUsers.has("*") || deps.boxUsers.has(grant.userId))) {
		await drop();
		return new Response(null, { status: 404 });
	}
	const body = await readJson(request);
	if (body === undefined) return refuse("bad-request", 413);
	if (body === null) return refuse("bad-request", 400);
	const log = deps.log ?? ((m, d) => console.warn(m, d));
	const startedAt = Date.now();
	try {
		// The three checks read only what the grant names, so they go together
		// (each is a database round trip); they are still answered in this order.
		const [turn, active, cancelled] = await Promise.all([
			deps.ops.loadOwnedIdentity
				? deps.ops.loadOwnedIdentity(grant)
				: deps.ops.loadOwned(grant),
			deps.ops.boxActive(grant.boxId),
			deps.ops.cancelRequested(grantedTurn(grant)),
		]);
		if (!turn) return refuse("lease-lost", 409);
		if (!active) return refuse("forbidden", 403);
		if (cancelled) {
			await releaseTurnBoxVmIdentity(deps.vm, turn);
			return refuse("cancelled", 409);
		}
		if (path === RELEASE_PATH) {
			await releaseTurnBoxVmIdentity(deps.vm, turn);
			return reply({ ok: true });
		}
		if (path === TURN_BOX_VM_PATHS.plan) {
			if (!vmPlanRequest.safeParse(body).success)
				return refuse("bad-request", 400);
			return reply(vmPlanResponse.parse(await deps.vm.plan(turn)));
		}
		if (path === TURN_BOX_VM_PATHS.ensure) {
			const input = vmEnsureRequest.safeParse(body);
			if (!input.success) return refuse("bad-request", 400);
			const timing = ensureTiming(turn, startedAt);
			return await withTurnTimingMarks(
				() => {},
				() => ensure(deps, turn, input.data, timing),
				timing.span,
			).finally(() => timing.write("failed"));
		}
		// pause and op act on the VM the chat holds now, nothing else.
		const input = (
			path === TURN_BOX_VM_PATHS.pause ? vmPauseRequest : vmOpRequest
		).safeParse(body);
		if (!input.success) return refuse("bad-request", 400);
		const data = input.data as { vm: string };
		const current = await deps.vm.currentVm(turn);
		if (!current || current !== data.vm) return refuse("wrong-vm", 409);
		if (path === TURN_BOX_VM_PATHS.pause) {
			const facts = input.data as z.infer<typeof vmPauseRequest>;
			return reply(
				vmPauseResponse.parse({
					result: await deps.vm.pause(turn, current, facts),
				}),
			);
		}
		return await runOp(
			deps.vm.machines,
			input.data as z.infer<typeof vmOpRequest>,
		);
	} catch (error) {
		log("Turn box vm request failed.", { path, message: failureText(error) });
		return refuse("unavailable", 503);
	}
}

async function ensure(
	deps: TurnBoxVmRouteDeps,
	turn: ApiTurn,
	input: z.infer<typeof vmEnsureRequest>,
	timing: EnsureTiming,
): Promise<Response> {
	// The whole wait is watched, from the wake to the first command that
	// answers: a slow machine is slow at each step, not only at starting.
	const waking = wakingNoticeWatch();
	try {
		return await ensureWatched(deps, turn, input, timing, waking);
	} finally {
		await waking.settle();
	}
}

async function ensureWatched(
	deps: TurnBoxVmRouteDeps,
	turn: ApiTurn,
	input: z.infer<typeof vmEnsureRequest>,
	timing: EnsureTiming,
	waking: ReturnType<typeof wakingNoticeWatch>,
): Promise<Response> {
	const { vm } = deps;
	timing.mark("checked");
	// Runtime secrets: the box's VM token could read them (the identity runs
	// as the Linux user that owns the env file), so the box never holds a
	// value: the edge writes the project's secrets file onto the VM below,
	// the identity is minted only when the VM can redact its own output
	// (`redactOnVm`, probed in grantClaudeBoxTools), and the box's commands
	// pass vmRedactedCommand. Admission is read beside it (neither changes
	// anything) and applied after it, as before.
	const [secrets, admitted] = await Promise.all([
		vm.hasRuntimeSecrets(turn),
		vm.admit(turn),
	]);
	// A VM that cannot redact (no python3, an unreadable env file) cannot serve
	// a box: the turn goes to its chat's object, which redacts at the edge, and
	// the box hears its lease is gone and lets go. This is the one case that
	// still hands a turn to an object.
	const handOff = async (reason: string) => {
		if (!deps.ops.handToObject || !turn.lease_id) return null;
		console.info("Turn handed from a box to its chat's object.", {
			turnId: turn.id,
			reason,
		});
		await deps.ops.handToObject(turn);
		return refuse("lease-lost", 409);
	};
	timing.mark("admitted");
	if (!admitted.ok)
		return refuse("admission", 429, {
			reason: admitted.reason,
			message: admitted.message,
		});
	const store = vm.identityStore(turn);
	// The identity needs a running VM, not its checkout: it is minted as soon
	// as the VM runs, beside the checkout (each was seconds of provider round
	// trips on every box turn's first step). grantClaudeBoxTools first deletes
	// the turn's earlier identity (a lost VM's, or a token the box lost), then
	// mints for this VM only.
	type Granting = Promise<
		| { vm: string; kept: true }
		| { vm: string; granted: ClaudeBoxToolGrant | null }
	>;
	const grantFor = (vmId: string): Granting =>
		(async () => {
			if (
				!input.remint &&
				input.knownVm === vmId &&
				(await store.current()) !== null
			)
				return { vm: vmId, kept: true as const };
			return {
				vm: vmId,
				granted: await grantClaudeBoxTools({
					machines: vm.machines,
					vm: WorkspaceId(vmId),
					store,
					redactOnVm: secrets,
				}),
			};
		})();
	let early: Granting | undefined;
	// Start/resume (or replace a lost VM) first: an identity cannot, and this
	// is also what resumes a VM the thinking pause froze.
	let vmId: string;
	try {
		vmId = await vm.prepare(turn, {
			...(input.pinnedBase ? { pinnedBase: input.pinnedBase } : {}),
			onPhase: timing.mark,
			onExistingMachine: waking.watch,
			onRunning: (running) => {
				timing.mark("running");
				waking.running();
				// With runtime secrets the identity waits for the secrets file: a
				// fresh VM has none yet, so its redaction probe would fail.
				if (!secrets) early ??= grantFor(running);
			},
		});
	} catch (error) {
		// An identity minted early stays on the turn: its end, Stop or the
		// sweep deletes it, as for any other.
		await early?.catch(() => undefined);
		// Freestyle refused the machine for capacity (its account cap or a full disk), after the start ladder: the
		// chat's object serves the turn instead. It can place the chat on EC2 or queue it calmly, as a first turn
		// does, where the box could only fail the turn (2026-12-05: 55 box turns failed this way in one run).
		if (freestyleRunningCapRefusal(error) || freestyleStorageRefusal(error)) {
			const handed = await handOff("freestyle-refused");
			if (handed) return handed;
		}
		if (isWorkspaceDiskFull(error)) {
			deps.log?.("Turn box vm has no disk space left.", { turnId: turn.id });
			return refuse("unavailable", 503, {
				reason: DISK_FULL_REFUSAL,
				message: DISK_FULL_MESSAGE,
			});
		}
		// Waiting does not change it: the box stops after a few tries.
		if (certainStartRefusal(error)) {
			deps.log?.("Turn box vm start refused for good.", {
				message: failureText(error),
			});
			return refuse("unavailable", 503, { reason: CERTAIN_START_REFUSAL });
		}
		throw error;
	}
	timing.mark("prepared");
	// The project's secrets file goes onto the VM before the redaction probe
	// (so a fresh VM's first turn is redactable too). A failed write is a failed
	// ensure (503), never a turn run without its secrets file or unredacted.
	if (secrets) await vm.writeSecrets(turn, vmId);
	let decided = await (early ?? grantFor(vmId));
	// The VM was replaced after it first ran: the grant is for the new one.
	if (decided.vm !== vmId) decided = await grantFor(vmId);
	timing.mark("granted");
	timing.write("ready");
	if ("kept" in decided)
		return reply(vmEnsureResponse.parse({ vm: vmId, grant: null }));
	const granted = decided.granted;
	if (!granted)
		return (
			// No grant: the VM cannot redact its output, or the provider grants no
			// identity at all (an EC2 machine: its tools stay on the edge). Either
			// way the chat's object serves the turn.
			(await handOff(secrets ? "no-redaction" : "no-identity")) ??
			refuse("unavailable", 503, { reason: "no-grant" })
		);
	return reply(
		vmEnsureResponse.parse({
			vm: granted.vmId,
			grant: {
				token: granted.token,
				linuxUser: granted.linuxUser,
				redactOnVm: granted.redactOnVm === true,
			},
		}),
	);
}

type EnsureTiming = ReturnType<typeof ensureTiming>;

/**
 * One log line per vm/ensure (`box-vm-ensure`): ms from the request's start
 * to each phase it reached, so the box path's workspace time can be split
 * on a deployed edge, with the parts inside the preparation (turnSpan) and,
 * for one that did not get ready, that it failed and when. The turn id,
 * phase and span names only.
 */
function ensureTiming(turn: ApiTurn, startedAt: number) {
	const phases: Record<string, number> = {};
	const record = turnTiming({ turnId: turn.id, step: 0, startedAt });
	let written = false;
	return {
		span: record.span,
		mark(
			phase:
				| BoxPreparationPhase
				| "checked"
				| "admitted"
				| "running"
				| "prepared"
				| "granted",
		) {
			phases[phase] ??= Date.now() - startedAt;
		},
		/** Once: the first word on how it ended stands. */
		write(outcome: "ready" | "failed") {
			if (written) return;
			written = true;
			if (outcome === "failed") phases.end = Date.now() - startedAt;
			console.info(
				"box-vm-ensure",
				JSON.stringify({
					turn: turn.id,
					...(outcome === "failed" ? { outcome } : {}),
					phases,
					spans: record.spans(),
				}),
			);
		},
	};
}

/** The turn the grant names, for the checks that need only who it is. */
function grantedTurn(grant: TurnBoxGrant): ApiTurn {
	return {
		id: grant.turnId,
		lease_id: grant.leaseId,
		user_id: grant.userId,
		session_id: grant.sessionId,
	} as ApiTurn;
}

async function runOp(
	machines: WorkspaceMachines,
	op: z.infer<typeof vmOpRequest>,
) {
	const id = WorkspaceId(op.vm);
	switch (op.op) {
		case "keepAwakeForBackground":
			await machines.keepAwakeForBackground?.(id);
			break;
		case "settleIdleTimeout":
			await machines.settleIdleTimeout?.(id);
			break;
		case "applyNetworkPolicy":
			await machines.applyNetworkPolicy?.(id, op.policy);
			break;
		case "snapshotEnvironment":
			return reply(
				vmOpResponse.parse({
					ok: true,
					snapshotId: await machines.snapshotEnvironment(
						id,
						op.slug,
						op.sizeId,
					),
				}),
			);
	}
	return reply(vmOpResponse.parse({ ok: true }));
}
