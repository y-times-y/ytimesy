import { ec2TemplateBuiltAt } from "#/domain/ec2-template";

/**
 * A template stays this long after it stops being a project's current one: a
 * chat that read its name just before a rebuild can still start from it.
 */
export const TEMPLATE_GRACE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * The templates on hosts that no project needs: not the current template of
 * any workspace and older than the grace period (so the newest of each
 * project always stays, and a project that was deleted loses its image). An
 * unknown current set removes nothing; names that are not project templates
 * are never touched.
 */
export function templatesToRemove(input: {
	readonly held: readonly string[];
	readonly current: ReadonlySet<string> | null;
	readonly now: Date;
}) {
	const { current } = input;
	if (!current) return [];
	return [...new Set(input.held)]
		.filter((name) => {
			const builtAt = ec2TemplateBuiltAt(name);
			return (
				builtAt !== null &&
				!current.has(name) &&
				input.now.getTime() - builtAt.getTime() > TEMPLATE_GRACE_MS
			);
		})
		.sort();
}

export type TemplateSweepDeps = {
	/** Template names on any host (health reports them). */
	readonly held: () => Promise<readonly string[]>;
	/** The template each workspace records as its current one. */
	readonly current: () => Promise<ReadonlySet<string>>;
	/** Removes a template from every host that has it. */
	readonly remove: (name: string) => Promise<unknown>;
	readonly now?: () => Date;
};

/**
 * Removes templates no project needs. Safe to repeat: a second run finds
 * nothing. A failed read removes nothing; a failed removal is left for the
 * next run and does not stop the others.
 */
export async function sweepEc2Templates(deps: TemplateSweepDeps) {
	const removed: string[] = [];
	let doomed: string[];
	try {
		const [held, current] = await Promise.all([deps.held(), deps.current()]);
		doomed = templatesToRemove({
			held,
			current,
			now: (deps.now ?? (() => new Date()))(),
		});
	} catch (error) {
		console.warn("The template sweep could not read; nothing removed.", {
			error: error instanceof Error ? error.message : String(error),
		});
		return { removed };
	}
	for (const name of doomed)
		try {
			await deps.remove(name);
			removed.push(name);
		} catch (error) {
			console.warn("A template could not be removed; the next sweep retries.", {
				template: name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	return { removed };
}
