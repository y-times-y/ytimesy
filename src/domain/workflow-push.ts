/**
 * Pushing GitHub Actions workflow files from a chat. GitHub refuses a push
 * from an App that creates or updates `.github/workflows/...` unless its
 * installation token carries `workflows: write`. ytimesy asks for that only
 * for a push to a branch other than the default (and not a protected one)
 * that touches a workflow file; see docs/workflow-push-security.md.
 */
export const WORKFLOW_DIRECTORY = ".github/workflows/";

export function countWorkflowPaths(paths: readonly string[]) {
	return paths.filter((path) => path.startsWith(WORKFLOW_DIRECTORY)).length;
}

/** The kill switch, YTIMESY_ALLOW_WORKFLOW_PUSH: on unless set to 0/false/off/no. */
export function workflowPushEnabled(
	env: Readonly<Record<string, string | undefined>>,
) {
	const value = env.YTIMESY_ALLOW_WORKFLOW_PUSH?.trim().toLowerCase();
	return !value || !["0", "false", "off", "no"].includes(value);
}

/** A named branch that is not the default one; an unknown default branch is never assumed safe. */
export function workflowPushBranchEligible(input: {
	branch: string;
	defaultBranch: string;
}) {
	return Boolean(
		input.branch &&
			input.defaultBranch &&
			input.branch.toLowerCase() !== input.defaultBranch.toLowerCase(),
	);
}

/** One audit row: no content, only the chat, repository, branch and how many workflow paths. */
export type WorkflowPushRecord = {
	userId: string;
	projectId: string;
	sessionId: string | null;
	owner: string;
	name: string;
	branch: string;
	pathCount: number;
	outcome: "requested" | "refused";
};

const GITHUB_WORKFLOW_REFUSAL =
	/refusing to allow a GitHub App to create or update workflow/i;

/** GitHub's answer to a push that changed a workflow file without the permission. */
export function isGithubWorkflowRefusal(text: string) {
	return GITHUB_WORKFLOW_REFUSAL.test(text);
}
