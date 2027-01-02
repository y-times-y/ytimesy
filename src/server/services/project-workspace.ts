import { Effect, Result } from "effect";
import { failureMessage } from "#/domain/failure-message";
import {
	DIRTY_BRANCH_SWITCH_MESSAGE,
	FETCHED_CHECKOUT_FAILED_MESSAGE,
} from "#/domain/git-branch-switch";
import type { WorkspaceId } from "#/domain/ids";
import {
	DEFAULT_MACHINE_PROVIDER,
	type MachineProviderKind,
} from "#/domain/machine-provider";
import { posixShellQuoted } from "#/domain/posix-command";
import {
	type ProjectCheckout,
	projectCheckoutFromFullName,
	projectCheckoutPath,
	providerClonedCheckoutPath,
} from "#/domain/project-checkout";
import {
	checkoutFolder,
	type Project,
	type ProjectRepository,
	primaryRepository,
	type RepositoryChoice,
	repositoriesForProject,
} from "#/domain/projects";
import type { PublicationAuthor } from "#/domain/publication";
import { sessionCloneBranch } from "#/domain/session-branch";
import {
	agentSessionMetadataForOwner,
	sessionHoldsUserMessage,
} from "#/server/adapters/agent-sessions";
import {
	PROJECT_CWD_PATH,
	preparedCheckoutFromReuse,
	reuseHostClonedCheckoutCommand,
	reusePreparedCheckoutCommand,
} from "#/server/adapters/freestyle/clone-project";
import {
	locateRepository,
	repositoryFileAtCommit,
} from "#/server/adapters/github";
import {
	cachedAuthorizedRepository,
	cachedBranchSha,
} from "#/server/adapters/github/cached-reads";
import { receiveBrokeredRepository } from "#/server/adapters/github/git-broker";
import { githubInstallationAccessToken } from "#/server/adapters/github/installation-token";
import { managedGitSetupCommand } from "#/server/adapters/managed-git-identity";
import {
	followRepository,
	listProjects,
	projectForOwner,
} from "#/server/adapters/projects";
import { githubAccessToken } from "#/server/auth/github-connection";
import { machineHome } from "./chat-checkouts";
import { managedGitAuthorForUser } from "./managed-git-author";
import type { WorkspaceMachines } from "./workspace-machines";

/** Effect wraps what a promise throws, so the message may sit a few causes down. */
function saysAnyOf(error: unknown, messages: readonly string[]): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
		const { message } = current;
		if (messages.some((text) => message.includes(text))) return true;
		current = current.cause;
	}
	return false;
}

const isDirtyBranchSwitch = (error: unknown) =>
	saysAnyOf(error, [DIRTY_BRANCH_SWITCH_MESSAGE]);

/** The look at a checkout already there failed: it reads, and writes only the author. */
const CHECKOUT_LOOK_FAILED_MESSAGE =
	"Could not prepare the existing managed checkout.";

/** How often a new chat's checkout is looked at again, and the pause between. */
const BUSY_CHECKOUT_RETRIES = 4;
const BUSY_CHECKOUT_WAIT_MS = 1_500;

/**
 * Reuses the sealed project checkout when the guest already has it.
 * Clones only when that directory is missing. A clean reused tree is
 * fast-forwarded to the project's branch; a dirty agent tree is not.
 * Guest exec cannot rewrite `/tmp/ytimesy-project-cwd` (permission denied);
 * the filesystem API can. Authenticated fetches run on the server; the
 * guest receives Git bundles, never an installation token.
 * On an EC2 workspace the host already cloned the primary repository into
 * /workspace when it made the workspace: that checkout is reused (and its
 * chat branch started there), never cloned again; without it the turn fails.
 * Additional repositories are cloned into $HOME/<repo> on either provider.
 */
export function ensureProjectCheckout(
	machines: WorkspaceMachines,
	workspaceId: WorkspaceId,
	checkout: ProjectCheckout | null,
	provider: MachineProviderKind = DEFAULT_MACHINE_PROVIDER,
	busyWaitMs = BUSY_CHECKOUT_WAIT_MS,
): Effect.Effect<string | null, Error> {
	return Effect.gen(function* () {
		for (const additional of checkout?.additionalRepositories ?? []) {
			yield* ensureSingleProjectCheckout(
				machines,
				workspaceId,
				additional,
				provider,
				null,
			);
		}
		// Two messages sent close together prepare the same new machine at once.
		// One then finds the other's files half written: it looks again shortly,
		// when the branch is there and nothing is in the way.
		for (let attempt = 0; ; attempt++) {
			const outcome = yield* Effect.result(
				ensureSingleProjectCheckout(
					machines,
					workspaceId,
					checkout,
					provider,
					providerClonedCheckoutPath(provider),
				),
			);
			if (Result.isSuccess(outcome)) return outcome.success;
			const passes =
				saysAnyOf(outcome.failure, [CHECKOUT_LOOK_FAILED_MESSAGE]) ||
				(!!checkout?.pinnedRevision &&
					saysAnyOf(outcome.failure, [
						DIRTY_BRANCH_SWITCH_MESSAGE,
						FETCHED_CHECKOUT_FAILED_MESSAGE,
					]));
			if (!passes || attempt >= BUSY_CHECKOUT_RETRIES)
				return yield* Effect.fail(outcome.failure);
			yield* Effect.sleep(busyWaitMs);
		}
	});
}

function ensureSingleProjectCheckout(
	machines: WorkspaceMachines,
	workspaceId: WorkspaceId,
	checkout: ProjectCheckout | null,
	provider: MachineProviderKind,
	/** Where the machine's provider cloned this repository; null: under $HOME, cloned here when missing. */
	providerCloned: string | null,
): Effect.Effect<string | null, Error> {
	return Effect.gen(function* () {
		if (!checkout) {
			return null;
		}
		const author = yield* Effect.promise(() =>
			managedGitAuthorForUser(checkout.userId),
		);
		const reused = yield* Effect.tryPromise(() =>
			machines.exec(
				workspaceId,
				providerCloned
					? reuseHostClonedCheckoutCommand(
							providerCloned,
							author,
							checkout.fullName,
						)
					: reusePreparedCheckoutCommand(
							checkout.folder,
							author,
							checkout.fullName,
						),
				15_000,
			),
		);
		if (reused.exitCode !== 0)
			return yield* Effect.fail(new Error(CHECKOUT_LOOK_FAILED_MESSAGE));
		const prepared = preparedCheckoutFromReuse(reused.stdout);
		if (prepared) {
			const reusedPath = prepared.path;
			// The reuse command already read the branch and the path note; a note
			// that already names this checkout is not written again. Whatever it
			// did not say takes its own round trip, as before.
			const [, branch] = yield* Effect.tryPromise(() =>
				Promise.all([
					prepared.cwdNote === reusedPath
						? undefined
						: machines.writeTextFile(
								workspaceId,
								PROJECT_CWD_PATH,
								`${reusedPath}\n`,
							),
					prepared.branch !== undefined
						? { stdout: prepared.branch }
						: machines.exec(
								workspaceId,
								`git -C ${posixShellQuoted(reusedPath)} branch --show-current`,
								15_000,
							),
				]),
			);
			const switching = branch.stdout.trim() !== checkout.workingBranch;
			// A pinned revision is always fetched: the checkout must land on it.
			if (
				!checkout.pinnedRevision &&
				(checkout.retainExistingBranch ||
					(checkout.preserveCurrentBranch && !switching))
			)
				return reusedPath;
			yield* Effect.tryPromise(() =>
				receiveBrokeredRepository(
					{
						exec: (command, timeout) =>
							machines.exec(workspaceId, command, timeout),
						writeTextFile: (path, text) =>
							machines.writeTextFile(workspaceId, path, text),
					},
					{
						...checkout,
						destination: reusedPath,
						mode: switching ? "switch" : "update",
					},
				),
			).pipe(
				Effect.catch((error) => {
					// A checkout on another branch than the one on record, with work
					// of its own: switching would overwrite it. The chat's agent (or
					// the user) moved it there, so the turn goes on where it is.
					// A pinned revision must land exactly, so it still fails.
					if (
						switching &&
						!checkout.pinnedRevision &&
						isDirtyBranchSwitch(error)
					) {
						console.warn(
							"Kept the checkout's own branch: it has uncommitted changes.",
							{ recordedBranch: checkout.workingBranch },
						);
						return Effect.void;
					}
					return switching || checkout.pinnedRevision
						? Effect.fail(
								error instanceof Error ? error : new Error(String(error)),
							)
						: Effect.void;
				}),
			);
			return reusedPath;
		}
		if (providerCloned)
			return yield* Effect.fail(
				new Error(
					`This workspace has no repository in ${providerCloned}: its host did not clone it when it made the workspace.`,
				),
			);
		const home = yield* Effect.promise(() =>
			machineHome(
				(command, timeoutMs) => machines.exec(workspaceId, command, timeoutMs),
				provider,
			),
		);
		const destination = projectCheckoutPath(home, checkout.folder);
		yield* Effect.tryPromise(() =>
			receiveBrokeredRepository(
				{
					exec: (command, timeout) =>
						machines.exec(workspaceId, command, timeout),
					writeTextFile: (path, text) =>
						machines.writeTextFile(workspaceId, path, text),
				},
				{ ...checkout, destination, mode: "clone" },
			),
		);
		yield* configureManagedCheckout(machines, workspaceId, destination, author);
		// As a reused checkout does: a machine booted without the project's
		// template (no build wrote it) finds its repository here. The primary
		// repository is cloned last, so its path is the one left.
		yield* Effect.tryPromise(() =>
			machines.writeTextFile(workspaceId, PROJECT_CWD_PATH, `${destination}\n`),
		);
		return destination;
	}).pipe(Effect.mapError((cause) => new Error(failureMessage(cause))));
}

function configureManagedCheckout(
	machines: WorkspaceMachines,
	workspaceId: WorkspaceId,
	directory: string,
	author: PublicationAuthor | null,
) {
	return Effect.tryPromise(async () => {
		const result = await machines.exec(
			workspaceId,
			managedGitSetupCommand(directory, author),
			15_000,
		);
		if (result.exitCode !== 0)
			throw new Error("Could not configure the managed Git identity.");
	});
}

/**
 * Clone uses the signed-in owner's Postgres project.
 */
export function loadTenantProjectCheckout(scope: {
	readonly userId: string;
	readonly projectId?: string;
	readonly sessionId?: string;
}): Effect.Effect<ProjectCheckout | null, Error> {
	return Effect.tryPromise(async () => {
		const project = scope.projectId
			? await projectForOwner(scope.userId, scope.projectId)
			: ((await listProjects(scope.userId))[0] ?? null);
		if (!project) return null;
		// Asked for now: the checkout needs it as soon as the machine runs.
		void managedGitAuthorForUser(scope.userId);
		// Metadata only: the chat's items can be megabytes and this runs every
		// step. They are read below, and only for a chat with no working branch.
		let session = scope.sessionId
			? await agentSessionMetadataForOwner(scope.userId, scope.sessionId)
			: null;
		if (session && session.projectId !== project.id)
			throw new Error("This chat is not in the selected project.");
		while (session?.parentSessionId && !session.workingBranch) {
			session = await agentSessionMetadataForOwner(
				scope.userId,
				session.parentSessionId,
			);
			if (!session || session.projectId !== project.id)
				throw new Error("This task's parent is not available.");
		}
		const checkout = await checkoutForProject(
			scope.userId,
			session?.workingBranch
				? { ...project, branch: session.baseBranch ?? session.workingBranch }
				: project,
			session?.workingBranch,
		);
		if (!checkout) return null;
		const legacyConversation =
			session !== null &&
			!session.workingBranch &&
			// Whether it holds a user message, answered in the database.
			(await sessionHoldsUserMessage(scope.userId, session.id));
		const additionalRepositories = [];
		for (const repository of repositoriesForProject(project).slice(1)) {
			const additional = await checkoutForProject(
				scope.userId,
				{ ...repository, id: project.id },
				null,
				repository,
			);
			if (additional) additionalRepositories.push(additional);
		}
		return {
			...checkout,
			retainExistingBranch: legacyConversation,
			additionalRepositories,
			preserveCurrentBranch:
				Boolean(session?.workingBranch) || legacyConversation,
		};
	}).pipe(Effect.mapError((error) => new Error(failureMessage(error))));
}

/**
 * GitHub reads of a checkout before its VM is ready, sharing one read-only
 * installation token.
 */
export function checkoutGitHubReads(
	checkout: Pick<
		ProjectCheckout,
		"installationId" | "name" | "fullName" | "branch"
	>,
) {
	let token: Promise<string> | undefined;
	const readToken = () => {
		token ??= githubInstallationAccessToken(checkout.installationId, {
			repositoryNames: [checkout.name],
			contents: "read",
		});
		return token;
	};
	return {
		/**
		 * The commit a chat's new branch starts from: the head of the base
		 * branch the checkout fetches. Pinned on the checkout
		 * (pinnedRevision), it is also the chat's baseline.
		 */
		baseRevision: async (): Promise<string | null> => {
			// Kept 20 s across isolates: a burst of new chats pins one tip.
			const sha = await cachedBranchSha({
				scope: "installation",
				installationId: Number(checkout.installationId),
				fullName: checkout.fullName,
				branch: checkout.branch,
				token: readToken,
			});
			return sha && /^[a-f0-9]{40,64}$/.test(sha) ? sha : null;
		},
		/** A file of the checkout's repository at a commit; see repositoryFileAtCommit. */
		fileAt: async (revision: string, path: string) =>
			repositoryFileAtCommit(
				await readToken(),
				checkout.fullName,
				revision,
				path,
			),
	};
}

async function checkoutForProject(
	userId: string,
	project: Project,
	workingBranch?: string | null,
	repository: Pick<
		ProjectRepository,
		"fullName" | "folder"
	> = primaryRepository(project),
) {
	const current = await currentRepository(userId, project);
	return projectCheckoutFromFullName({
		userId,
		projectId: project.id,
		fullName: current.fullName,
		folder: checkoutFolder(repository),
		branch: sessionCloneBranch({
			selectedBranch: project.branch,
			defaultBranch: current.defaultBranch,
			title: checkoutFolder(repository),
			id: String(project.repositoryId),
		}),
		workingBranch: workingBranch ?? project.branch,
		installationId: current.installationId,
	});
}

/**
 * The project's repository as GitHub has it now, by its id: renamed or moved
 * since it was added, the project follows it before anything uses the name.
 * GitHub not answering leaves what is saved.
 */
async function currentRepository(
	userId: string,
	project: Project,
): Promise<
	Pick<RepositoryChoice, "fullName" | "installationId" | "defaultBranch">
> {
	try {
		// Kept 60 s across isolates; a hit mints no token and asks GitHub nothing.
		const kept = await cachedAuthorizedRepository({
			userId,
			installationId: project.installationId,
			repositoryId: project.repositoryId,
			token: () => githubAccessToken(userId),
		});
		if (
			kept.fullName === project.fullName &&
			kept.installationId === project.installationId
		)
			return kept;
		// The kept answer can be a minute old: only a fresh one changes the project.
		const current = await locateRepository(
			await githubAccessToken(userId),
			project.installationId,
			project.repositoryId,
		);
		await followRepository(userId, project.id, project, current);
		return current;
	} catch {
		return { ...project, defaultBranch: project.branch };
	}
}
