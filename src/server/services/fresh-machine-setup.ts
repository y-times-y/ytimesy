import type { ModelMessage } from "ai";
import { failureMessage } from "#/domain/failure-message";
import {
	backgroundInstallCommand,
	type CaughtUpRepository,
	FRESH_INSTALL_FILES,
	freshMachineEnvironmentReport,
	freshMachineInstall,
	INSTALL_STATE_PATH,
	type RepositoryInstall,
	type SetupCatchUpInstall,
	setupCatchUpNote,
} from "#/domain/fresh-machine-setup";
import type { WorkspaceId } from "#/domain/ids";
import { posixShellQuoted as quote } from "#/domain/posix-command";
import { ENVIRONMENT_RECIPE_PATH } from "#/domain/project-environment";
import { repositoriesForProject } from "#/domain/projects";
import { latestEnvironmentRecipes } from "../adapters/environment-recipes";
import { projectForOwner } from "../adapters/projects";
import { guestNodePath } from "../adapters/repository-setup";
import {
	finishSetupCatchUp,
	takeFreshInstallStart,
	takeSetupCatchUp,
} from "../adapters/setup-catch-up";
import { chatCheckouts } from "./chat-checkouts";
import { gitRuntimeOverMachines } from "./chat-workspace";
import type { WorkspaceMachines } from "./workspace-machines";

type GuestMachine = {
	readonly machines: Pick<
		WorkspaceMachines,
		"exec" | "writeTextFile" | "readTextFile"
	>;
	readonly vm: WorkspaceId;
};

/** The project's repositories with the setup saved for each (none before setup saves one). */
async function projectRepositorySetups(userId: string, projectId: string) {
	const [project, saved] = await Promise.all([
		projectForOwner(userId, projectId),
		latestEnvironmentRecipes(userId, projectId),
	]);
	if (!project) throw new Error("Project is not available.");
	return {
		project,
		repositories: repositoriesForProject(project).map((repo) => ({
			fullName: repo.fullName,
			recipe: saved.get(repo.repositoryId)?.recipe ?? null,
		})),
	};
}

const ENVIRONMENT_REPORT_PATH = "/tmp/ytimesy-environment.json";

/** Says on the machine that an install is about to start; never throws. */
export const markFreshInstallStarting = (guest: GuestMachine) =>
	setInstallState(guest, `echo starting > ${INSTALL_STATE_PATH}`);

const setInstallState = (guest: GuestMachine, command: string) =>
	guest.machines
		.exec(guest.vm, command, 10_000)
		.then(() => undefined)
		.catch(() => undefined);

/** Nothing will install: commands stop speaking of it. */
const clearInstallState = (guest: GuestMachine) =>
	setInstallState(guest, `rm -f ${INSTALL_STATE_PATH}`);

/**
 * On a chat machine that booted without the project's template (the
 * project's first build is still running, or failed), once its turn cloned
 * the project: chooses each repository's install as the build would, writes
 * the environment report the agent reads, and starts the installs in the
 * background. Runs once per machine (the boot's catch-up row); never throws.
 */
export async function startFreshMachineInstall(
	guest: GuestMachine,
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly sessionId: string;
		/** This boot was marked as about to install (markFreshInstallStarting). */
		readonly marked?: boolean;
	},
) {
	let taken = false;
	try {
		taken = await takeFreshInstallStart(input.sessionId);
		if (!taken) return input.marked ? clearInstallState(guest) : undefined;
		const { project, repositories } = await projectRepositorySetups(
			input.userId,
			input.projectId,
		);
		const checkouts = await chatCheckouts(
			gitRuntimeOverMachines(guest.machines),
			guest.vm,
			project,
		);
		const chosen = await Promise.all(
			repositories.map(async (repo) => {
				const directory = checkouts.find(
					(checkout) => checkout.repo.fullName === repo.fullName,
				)?.directory as string;
				const listed = await guest.machines.exec(
					guest.vm,
					`ls -1 ${quote(directory)}; printf '\\n${RECIPE_SEPARATOR}\\n'; cat ${quote(`${directory}/${ENVIRONMENT_RECIPE_PATH}`)} 2>/dev/null`,
					15_000,
				);
				const [files = "", fileRecipe = ""] = listed.stdout.split(
					`\n${RECIPE_SEPARATOR}\n`,
				);
				return {
					fullName: repo.fullName,
					directory,
					install: freshMachineInstall({
						files: files.split("\n").map((line) => line.trim()),
						fileRecipe: fileRecipe.trim() || null,
						savedRecipe: repo.recipe,
					}),
				};
			}),
		);
		await guest.machines.writeTextFile(
			guest.vm,
			ENVIRONMENT_REPORT_PATH,
			JSON.stringify(freshMachineEnvironmentReport(chosen)),
		);
		const installs = chosen.flatMap((repo): RepositoryInstall[] =>
			repo.install
				? [{ directory: repo.directory, install: repo.install }]
				: [],
		);
		if (!installs.length) return clearInstallState(guest);
		await guest.machines.exec(
			guest.vm,
			backgroundInstallCommand({
				installs,
				files: FRESH_INSTALL_FILES,
				statePath: INSTALL_STATE_PATH,
				prelude: guestNodePath(),
				terminal: "ytimesy-install",
			}),
			30_000,
		);
	} catch (error) {
		console.warn("A fresh chat machine's install could not be started.", {
			message: failureMessage(error).slice(0, 200),
		});
		if (taken) await clearInstallState(guest);
	}
}

const RECIPE_SEPARATOR = "--- ytimesy environment.json ---";

export type SetupCatchUpDependencies = {
	readonly take: (sessionId: string) => Promise<boolean>;
	readonly finish: (sessionId: string) => Promise<void>;
	readonly repositories: (
		userId: string,
		projectId: string,
	) => Promise<
		readonly {
			readonly fullName: string;
			readonly recipe: CaughtUpRepository["recipe"] | null;
		}[]
	>;
};

const catchUpDependencies: SetupCatchUpDependencies = {
	take: takeSetupCatchUp,
	finish: finishSetupCatchUp,
	repositories: async (userId, projectId) =>
		(await projectRepositorySetups(userId, projectId)).repositories,
};

/**
 * Before a model step (never while a command runs), once the step's inbox
 * read found the catch-up ready: a chat that started before the project's
 * setup and whose setup has since saved its recipe
 * gets the recipe's install run on its machine by us, without the model,
 * then one note. The install is waited for until `waitUntil` (at most
 * SETUP_INSTALL_WAIT_SECONDS); one still running is named as such. A
 * failure to run it is in the note too; the chat always continues.
 */
export async function withSetupCatchUp(
	input: {
		readonly sessionId: string;
		readonly userId: string;
		readonly projectId: string;
		readonly messages: ModelMessage[];
		readonly workspace: () => Promise<unknown>;
		/** When the step must stop waiting for the install (its command-wait deadline). */
		readonly waitUntil: number;
		readonly now?: () => number;
	},
	dependencies: SetupCatchUpDependencies = catchUpDependencies,
): Promise<{ messages: ModelMessage[]; changed: boolean }> {
	if (!(await dependencies.take(input.sessionId)))
		return { messages: input.messages, changed: false };
	try {
		const saved = (
			await dependencies.repositories(input.userId, input.projectId)
		).flatMap((repo): CaughtUpRepository[] =>
			repo.recipe ? [{ fullName: repo.fullName, recipe: repo.recipe }] : [],
		);
		// The running chat is never paused or changed: its machine keeps the
		// install it booted with, and the agent only learns what setup saved.
		const install: SetupCatchUpInstall = saved.some(
			(repo) => repo.recipe.install,
		)
			? { state: "not-run" }
			: { state: "none" };
		return {
			messages: [
				...input.messages,
				{
					role: "user",
					content: setupCatchUpNote({ repositories: saved, install }),
				},
			],
			changed: true,
		};
	} finally {
		await dependencies.finish(input.sessionId).catch(() => undefined);
	}
}
