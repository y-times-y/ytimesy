/**
 * How a builder integrates a writer that worked on its own copy of the
 * checkout and returned a patch and git ref (a product writer on a VM fork,
 * or the Harbor bridge's helpers=write-tree writer on a git worktree): one
 * sentence, so the bridge measures the product's own integration step.
 * Used by the product orchestration block (subagent-instructions.ts) and
 * the bridge helper section (evals/harbor_v2/helpers.ts). The builder stages
 * its own work first: `git apply -3` works on the index and refuses a file
 * whose unstaged edits differ from it ("does not match index"), even when
 * the hunks do not overlap; once staged, non-overlapping hunks apply and
 * overlapping ones become conflicts to resolve (the 2026-10-28 live test).
 */
export const WRITER_PATCH_APPLY = (patch: string) =>
	`git add -A && git apply -3 ${patch}`;

export const WRITER_PATCH_INTEGRATION = `Integrate a writer's part by reviewing its patch (\`git diff <base> <ref>\`), applying it with \`${WRITER_PATCH_APPLY("<patch>")}\` (your own edits staged first) and rerunning its checks yourself.`;

/**
 * What a builder reads when the runtime applied a writer's finished work to
 * its own checkout (a chat on a computer): nothing is left to apply, and the
 * builder's turn commit takes it. When the patch did not apply (the builder
 * changed the same lines meanwhile) nothing changed; the builder resolves it.
 */
/** What the report says of a patch the runtime applied to the lead's checkout (also how a woken turn knows to commit it). */
export const WRITER_PATCH_APPLIED =
	"were applied to your checkout, staged and uncommitted";

export function appliedWriterPatchBlock(input: {
	readonly label: string;
	readonly files: number;
	readonly added: number;
	readonly removed: number;
	readonly path: string;
	readonly base: string;
	readonly ref: string;
	readonly failure?: string;
}) {
	if (input.failure)
		return [
			`Writer ${input.label}'s changes could not be applied to your checkout (${input.failure.slice(0, 400)}); your checkout is unchanged.`,
			`Patch: ${input.path}   Ref: ${input.ref}   Base: ${input.base}`,
			`Review with \`git diff ${input.base} ${input.ref}\`, then resolve it: \`${WRITER_PATCH_APPLY(input.path)}\` and fix the conflicts, or make the change yourself. Do not report the work done until it is in your checkout.`,
		].join("\n");
	return `Writer ${input.label}'s changes (${input.files} file${input.files === 1 ? "" : "s"}, +${input.added} −${input.removed}) ${WRITER_PATCH_APPLIED}: do not apply the patch again. Check them (\`git diff --staged\`), run the checks, and they are committed with your turn.`;
}
