import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Two production deployers (scripts/deploy-production.ts) and the lock they
 * share on one machine (scripts/deploy-lock.ts acquireDeployLock).
 *
 * The lock is a file: an exclusive create that writes `{pid,since}` (the
 * create and the write are two observable moments: another process can open
 * the file between them and read it empty), or, when it exists, a read of
 * the holder, a liveness check of its pid, and a plain overwrite when the
 * holder is gone or unreadable. Release removes the file only if it still
 * names this pid.
 */
type LockPc = "start" | "created" | "read" | "held" | "refused" | "done";
export type LockState = {
	file: { pid: number | null } | null;
	deployers: {
		pid: number;
		pc: LockPc;
		holder: number | null;
		alive: boolean;
	}[];
	events: string[];
};

export function deployLockModel(options: {
	/** A lock file left behind by a deploy whose process is gone. */
	staleLockOf?: number;
}): ProtocolModel<LockState> {
	return {
		initial: {
			file: options.staleLockOf ? { pid: options.staleLockOf } : null,
			deployers: [1, 2].map((pid) => ({
				pid,
				pc: "start" as LockPc,
				holder: null,
				alive: true,
			})),
			events: [],
		},
		steps: (state) => state.deployers.flatMap((_, i) => lockSteps(state, i)),
		violations: (state) =>
			state.deployers.filter((d) => d.pc === "held" && d.alive).length > 1
				? ["!two-deployers-hold-the-lock"]
				: [],
	};
}

const cloneLock = (s: LockState): LockState => JSON.parse(JSON.stringify(s));
const isAlive = (s: LockState, pid: number | null) =>
	pid !== null && s.deployers.some((d) => d.pid === pid && d.alive);

function lockSteps(state: LockState, i: number): ModelStep<LockState>[] {
	const me = state.deployers[i];
	if (!me?.alive) return [];
	const next = cloneLock(state);
	const self = next.deployers[i] as LockState["deployers"][number];
	const name = `deployer ${me.pid}`;
	switch (me.pc) {
		case "start":
			if (next.file === null) {
				next.file = { pid: null };
				self.pc = "created";
				return [{ label: `${name} creates the lock file (still empty)`, next }];
			}
			self.pc = "read";
			self.holder = next.file.pid;
			return [
				{
					label: `${name} finds the lock file and reads holder ${me.pid === next.file.pid ? "itself" : String(next.file.pid ?? "(empty)")}`,
					next,
				},
			];
		case "created":
			next.file = { pid: me.pid };
			self.pc = "held";
			return [{ label: `${name} writes its pid into the lock file`, next }];
		case "read":
			if (isAlive(state, me.holder)) {
				self.pc = "refused";
				return [{ label: `${name} sees a live holder and stops`, next }];
			}
			next.file = { pid: me.pid };
			self.pc = "held";
			return [
				{
					label: `${name} takes the lock over (holder gone or unreadable)`,
					next,
				},
			];
		case "held": {
			const crash = cloneLock(state);
			(crash.deployers[i] as { alive: boolean }).alive = false;
			if (next.file?.pid === me.pid) next.file = null;
			self.pc = "done";
			return [
				{ label: `${name} finishes and releases`, next },
				{ label: `${name} dies holding the lock`, next: crash },
			];
		}
		default:
			return [];
	}
}

/**
 * Rollback after a failed smoke check (deploy-production.ts with
 * production-deploy-steps.ts rollbackDecision), for deployers the lock does
 * not order: two machines (each chat has its own VM), or two processes that
 * both passed the lock above. Deployer A's build fails its smoke check, B's
 * passes. Each reads the live version as `previous` before uploading; A then
 * reads the live version again, decides (roll back only when it still
 * serves A's upload), and runs the rollback as a separate step.
 */
type DeployPc = "start" | "readPrevious" | "deployed" | "decided" | "done";
export type RollbackState = {
	live: string;
	a: { pc: DeployPc; previous: string | null };
	b: { pc: DeployPc; previous: string | null };
};

export function rollbackModel(): ProtocolModel<RollbackState> {
	return {
		initial: {
			live: "v0",
			a: { pc: "start", previous: null },
			b: { pc: "start", previous: null },
		},
		steps: (state) => [...deployerA(state), ...deployerB(state)],
		violations: (state) =>
			state.a.pc === "done" && state.b.pc === "done" && state.live !== "B"
				? ["!good-deploy-lost-to-rollback"]
				: [],
	};
}

const cloneRb = (s: RollbackState): RollbackState =>
	JSON.parse(JSON.stringify(s));

function deployerB(state: RollbackState): ModelStep<RollbackState>[] {
	const next = cloneRb(state);
	if (state.b.pc === "start") {
		next.b = { pc: "readPrevious", previous: state.live };
		return [{ label: `B reads the live version (${state.live})`, next }];
	}
	if (state.b.pc === "readPrevious") {
		next.live = "B";
		next.b.pc = "done";
		return [{ label: "B uploads its build and passes the smoke check", next }];
	}
	return [];
}

function deployerA(state: RollbackState): ModelStep<RollbackState>[] {
	const next = cloneRb(state);
	switch (state.a.pc) {
		case "start":
			next.a = { pc: "readPrevious", previous: state.live };
			return [{ label: `A reads the live version (${state.live})`, next }];
		case "readPrevious":
			next.live = "A";
			next.a.pc = "deployed";
			return [{ label: "A uploads its build; its smoke check fails", next }];
		case "deployed":
			// rollbackDecision: "roll-back" only while A's upload is still live.
			if (state.live === "A") {
				next.a.pc = "decided";
				return [
					{
						label: "A sees its own upload still live and decides to roll back",
						next,
					},
				];
			}
			next.a.pc = "done";
			return [
				{
					label: "A sees another upload live and leaves it (superseded)",
					next,
				},
			];
		case "decided":
			next.live = state.a.previous ?? "v0";
			next.a.pc = "done";
			return [{ label: `A rolls back to ${state.a.previous}`, next }];
		default:
			return [];
	}
}
