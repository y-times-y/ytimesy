/**
 * Models an account was refused for ("your limit for this model is 0",
 * model-allowance.ts), kept in its connection's `plan_usage` JSON beside the
 * usage reading, so they move with the account when accounts are switched.
 * Automatic switching passes over them and the picker marks them; a person
 * may still pick one.
 */

/**
 * How long a refusal is remembered. Long enough that a working evening is not
 * spent asking again; short enough that an upgraded plan, or a refusal that
 * was only a bad hour at the provider, is found without the person doing
 * anything.
 */
export const MODEL_REFUSAL_MS = 60 * 60_000;

/** The models still refused at `now`, from a connection's saved `modelRefusals`; undefined when none. */
export function refusedModelIds(
	refusals: unknown,
	now: number,
): readonly string[] | undefined {
	if (!refusals || typeof refusals !== "object") return undefined;
	const ids = Object.entries(refusals).flatMap(([id, until]) =>
		typeof until === "number" && until > now ? [id] : [],
	);
	return ids.length ? ids : undefined;
}
