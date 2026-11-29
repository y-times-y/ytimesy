import {
	type WorkflowPushRecord,
	workflowPushBranchEligible,
	workflowPushEnabled,
} from "#/domain/workflow-push";
import { githubClient } from "../adapters/github";
import { githubInstallationAccessToken } from "../adapters/github/installation-token";
import {
	projectAllowsWorkflowPush,
	workflowPushGrants,
} from "../adapters/workflow-push-grants";

/** One push that may need `workflows: write`. */
export type WorkflowPushRequest = {
	userId: string;
	projectId: string;
	/** The chat; null for a server push that names none. */
	sessionId: string | null;
	installationId: number;
	owner: string;
	name: string;
	branch: string;
	/** The repository's default branch as GitHub reports it. */
	defaultBranch: string;
	/** Workflow files the push changes (0: an ordinary push). */
	workflowPathCount: number;
};

export type WorkflowPushDeps = {
	env?: Readonly<Record<string, string | undefined>>;
	/** The project's own switch (project.allow_workflow_push). */
	projectAllows(userId: string, projectId: string): Promise<boolean>;
	/** Whether GitHub protects this branch; a failure counts as protected. */
	branchProtected(
		installationId: number,
		owner: string,
		name: string,
		branch: string,
	): Promise<boolean>;
	/** An installation token for this repository with contents and workflows write. */
	mint(installationId: number, name: string): Promise<string>;
	/** The audit row behind the daily digest's counter. */
	record(row: WorkflowPushRecord): Promise<void>;
	log?(message: string, fields: Record<string, unknown>): void;
};

/**
 * The token for a push that changes workflow files, or null for the
 * ordinary contents token. Only for a branch that is neither the default
 * nor protected, with the kill switch and the project setting on. Each
 * request is logged (chat, repository, branch, number of paths; no
 * content) and recorded; the record never blocks the push.
 */
export async function workflowPushToken(
	request: WorkflowPushRequest,
	deps: WorkflowPushDeps,
): Promise<string | null> {
	if (request.workflowPathCount <= 0) return null;
	if (!workflowPushEnabled(deps.env ?? process.env)) return null;
	if (!workflowPushBranchEligible(request)) return null;
	const allowed = await deps
		.projectAllows(request.userId, request.projectId)
		.catch(() => false);
	if (!allowed) return null;
	const isProtected = await deps
		.branchProtected(
			request.installationId,
			request.owner,
			request.name,
			request.branch,
		)
		.catch(() => true);
	if (isProtected) return null;
	(deps.log ?? ((message, fields) => console.info(message, fields)))(
		"workflow-push.permission-requested",
		{
			chatId: request.sessionId,
			repo: `${request.owner}/${request.name}`,
			branch: request.branch,
			paths: request.workflowPathCount,
		},
	);
	await deps
		.record({
			userId: request.userId,
			projectId: request.projectId,
			sessionId: request.sessionId,
			owner: request.owner,
			name: request.name,
			branch: request.branch,
			pathCount: request.workflowPathCount,
			outcome: "requested",
		})
		.catch(() =>
			console.warn("Workflow push audit row failed.", {
				repo: `${request.owner}/${request.name}`,
			}),
		);
	return deps.mint(request.installationId, request.name).catch(() => null);
}

/** The production reads: the project setting, GitHub's branch protection, the token and the audit table. */
export const workflowPushDeps: WorkflowPushDeps = {
	projectAllows: projectAllowsWorkflowPush,
	async branchProtected(installationId, owner, name, branch) {
		const token = await githubInstallationAccessToken(installationId, {
			repositoryNames: [name],
			contents: "read",
		});
		try {
			const found = await githubClient(token).repos.getBranch({
				owner,
				repo: name,
				branch,
			});
			return found.data.protected;
		} catch (cause) {
			// A branch this push creates is not on GitHub yet, so not protected.
			if ((cause as { status?: number }).status === 404) return false;
			throw cause;
		}
	},
	mint: (installationId, name) =>
		githubInstallationAccessToken(installationId, {
			repositoryNames: [name],
			contents: "write",
			workflows: "write",
		}),
	record: (row) => workflowPushGrants.record(row),
};
