import type { WorkspaceId } from "#/domain/ids";
import type { WorkspaceMachines } from "./workspace-machines";

/** How long a chat's machine may take to wake before a fresh one is made beside it. */
export const BACKUP_MACHINE_AFTER_MS = 15_000;
/** A wake quicker than this found the machine running or just paused: it answers. */
const QUICK_WAKE_MS = 1_500;
const ANSWER_LIMIT_MS = 10_000;
const ANSWER_TRIES = 12;

/** Puts the chat's saved work on a new machine; false when something of it would be missing there. */
export type PutSavedWork = (newMachine: string) => Promise<boolean>;

export type BackupMachine = {
	readonly afterMs: number;
	/** The chat's saved work when it is all the old machine holds, else null. */
	readonly savedWork: () => Promise<PutSavedWork | null>;
};

/**
 * Wakes the machine until a command runs on it. The provider calls a machine
 * running before its guest answers (2026-12-29: running after 40 s, and its
 * first command took 30 s more).
 */
export async function wakeUntilItAnswers(
	machines: Pick<WorkspaceMachines, "ensureRunning" | "exec">,
	vm: WorkspaceId,
	now: () => number = Date.now,
) {
	const startedAt = now();
	await machines.ensureRunning(vm);
	if (now() - startedAt < QUICK_WAKE_MS) return;
	for (let attempt = 1; attempt <= ANSWER_TRIES; attempt++) {
		const answered = await machines.exec(vm, "true", ANSWER_LIMIT_MS).then(
			(result) => result.exitCode === 0,
			() => false,
		);
		if (answered) return;
	}
	// Running and silent: the turn goes on as before and meets it itself.
}

/**
 * Waits for the chat's machine; when it is slow, makes a fresh one with the
 * chat's saved work beside it, and whichever is ready first is the chat's.
 * Resolves to the fresh machine when it took over, else null (the old one is
 * awake). A failed wake throws, as without a backup.
 *
 * Never two owners and nothing lost: the fresh machine is the chat's only once
 * it holds all of its work, else it is dropped and the old one waited for. The
 * old machine is never deleted here.
 */
export async function wakeOrTakeOver(input: {
	readonly backup: BackupMachine;
	readonly wake: () => Promise<void>;
	/** One of the few fresh machines made at once; null when all are taken. */
	readonly slot?: () => Promise<(() => Promise<void>) | null>;
	readonly copy: () => Promise<string>;
	readonly drop: (machine: string) => Promise<void>;
}): Promise<string | null> {
	let awake = false;
	const woken = input.wake().then(() => {
		awake = true;
		return null;
	});
	woken.catch(() => {});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const slow = await Promise.race([
		woken.then(() => false),
		new Promise<true>((resolve) => {
			timer = setTimeout(() => resolve(true), input.backup.afterMs);
		}),
	]).finally(() => clearTimeout(timer));
	if (!slow) return null;

	const takeOver = async (): Promise<string | null> => {
		const put = await input.backup.savedWork();
		if (!put || awake) return null;
		const release = input.slot ? await input.slot() : async () => {};
		if (!release) return null;
		let made: string | undefined;
		let whole = false;
		try {
			if (awake) return null;
			made = await input.copy();
			whole = !awake && (await put(made));
			return whole && !awake ? made : null;
		} finally {
			if (made && (!whole || awake)) await input.drop(made).catch(() => {});
			await release().catch(() => {});
		}
	};
	const taken = takeOver().catch((error: unknown) => {
		console.warn(
			"A backup machine could not take over; waiting for the chat's own.",
			{
				message: error instanceof Error ? error.message.slice(0, 200) : "",
			},
		);
		return null;
	});
	const fresh = await Promise.race([
		// Awake first, or refused: a refusal still lets the fresh one win.
		woken.catch(() => taken),
		taken.then((machine) => machine ?? woken),
	]);
	// It failed and no fresh one took over: the caller sees why.
	if (!fresh && !awake) await woken;
	// Both were ready at once and the chat's own won: the other goes.
	if (!fresh)
		void taken
			.then((machine) => (machine ? input.drop(machine) : undefined))
			.catch(() => {});
	return fresh;
}
