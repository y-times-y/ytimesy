import { posix } from "node:path";
import { providerHome } from "#/domain/checkpoint-paths";
import type { MachineProviderKind } from "#/domain/machine-provider";
import {
	HOST_CLONED_CHECKOUT_PATH,
	projectCheckoutPath,
	providerClonedCheckoutPath,
} from "#/domain/project-checkout";
import {
	checkoutFolder,
	type Project,
	type ProjectRepository,
	primaryRepository,
	repositoriesForProject,
} from "#/domain/projects";
import { PROJECT_CWD_PATH } from "../adapters/freestyle/clone-project";
import { repositoryDirectory } from "../adapters/repository-setup";

/** Runs a shell command on the chat's machine. */
type MachineShell = (
	command: string,
	timeoutMs: number,
) => Promise<{ readonly exitCode?: number; readonly stdout: string }>;

/**
 * The machine's own home folder, where a turn clones repositories. The clone
 * and everything that looks for a clone later ask here, so they cannot
 * disagree; the provider's known one counts only when the machine cannot say.
 */
export async function machineHome(
	shell: MachineShell,
	provider: MachineProviderKind,
) {
	const known = providerHome(provider);
	const home = await shell(`printf '%s' "\${HOME:-${known}}"`, 15_000).then(
		(result) => result.stdout.trim(),
		() => "",
	);
	return home.startsWith("/") ? home : known;
}

/**
 * Where a project's first repository is: what the machine recorded, or, before
 * it has (or once a cold restart cleared it), its provider's own place.
 */
export function firstCheckoutDirectory(
	recorded: string | null | undefined,
	repository: Pick<ProjectRepository, "fullName" | "folder">,
	provider?: MachineProviderKind | null,
) {
	const directory = recorded?.trim();
	return directory?.startsWith("/")
		? directory
		: ((provider && providerClonedCheckoutPath(provider)) ??
				repositoryDirectory(repository));
}

/**
 * Where a project's other repositories are, given the first one's folder:
 * next to it, except on a workspace host, which has the first in /workspace
 * and the others in the home folder (ensureProjectCheckout). `shell` is null
 * for a machine that must not be started to be asked.
 */
export async function otherCheckoutDirectories(
	shell: MachineShell | null,
	first: string,
	names: readonly string[],
) {
	if (!names.length) return [];
	const parent =
		first === HOST_CLONED_CHECKOUT_PATH
			? shell
				? await machineHome(shell, "ec2")
				: providerHome("ec2")
			: posix.dirname(first);
	return names.map((name) => projectCheckoutPath(parent, name));
}

/**
 * Where each of a chat's repositories is checked out on its machine: the one
 * answer for committing, pushing and reading a turn's work. The machine says
 * where its first repository is (PROJECT_CWD_PATH); before it has, its
 * provider's own place counts.
 */
export async function chatCheckouts(
	host: {
		exec(
			providerRef: string,
			argv: string[],
			env: Record<string, string>,
			timeoutMs: number,
		): ReturnType<MachineShell>;
		readTextFile?(providerRef: string, path: string): Promise<string | null>;
	},
	providerRef: string,
	project: Project,
	provider?: MachineProviderKind,
) {
	const first = firstCheckoutDirectory(
		await host.readTextFile?.(providerRef, PROJECT_CWD_PATH),
		primaryRepository(project),
		provider,
	);
	const repositories = repositoriesForProject(project);
	const others = repositories.filter(
		(repo) => repo.fullName !== project.fullName,
	);
	const directories = await otherCheckoutDirectories(
		(command, timeoutMs) =>
			host.exec(providerRef, ["bash", "-lc", command], {}, timeoutMs),
		first,
		others.map(checkoutFolder),
	);
	return repositories.map((repo) => ({
		repo,
		directory:
			repo.fullName === project.fullName
				? first
				: (directories[others.indexOf(repo)] as string),
	}));
}
