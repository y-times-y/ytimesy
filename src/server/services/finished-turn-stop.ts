/** The stop did not confirm: the machine did not answer, or a command outlived it. */
export class CommandStopUnconfirmed extends Error {
	constructor(options?: ErrorOptions) {
		super("Could not confirm cancellation of owned commands.", options);
		this.name = "CommandStopUnconfirmed";
	}
}

/** How long each try may take: the stop itself needs 0.2 s, a stalled machine far more. */
const FINISHED_STOP_LIMITS_MS = [10_000, 30_000, 60_000, 120_000] as const;

/**
 * Stops a finished turn's commands before its work is committed. The answer
 * is done, so a machine that stalls right here is waited for and asked again
 * with more time, not failed (production 2026-12-29 and 2026-12-31: two tries
 * of 10 s showed finished work as a failed turn).
 */
export async function stopFinishedTurnCommands(input: {
	readonly stop: (timeoutMs: number) => Promise<void>;
	/** True once the machine answers again. */
	readonly machineAnswers: () => Promise<boolean>;
	readonly signal: AbortSignal;
}) {
	for (const [attempt, limit] of FINISHED_STOP_LIMITS_MS.entries()) {
		try {
			return await input.stop(limit);
		} catch (error) {
			if (input.signal.aborted) throw error;
			if (
				attempt === FINISHED_STOP_LIMITS_MS.length - 1 ||
				!(await input.machineAnswers())
			)
				throw new CommandStopUnconfirmed({ cause: error });
		}
	}
}
