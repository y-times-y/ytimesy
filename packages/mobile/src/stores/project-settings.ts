import { create } from "zustand";
import type { EnvironmentBuildView } from "#/domain/environment-build-progress";
import type { RepositorySetup } from "#/domain/environment-detection";
import type { MachineSizeId } from "#/domain/machine-size";
import type {
	ProjectSecretKind,
	PublicProjectSecret,
} from "#/domain/project-secret";
import type { VmNetworkPolicy } from "#/domain/vm-network-policy";
import { call, getJson, postJson } from "@/lib/api";
import { useApp } from "./app";

export type MachineSetup = {
	readonly id: string;
	readonly status: string;
	readonly errorMessage: string | null;
	readonly build?: EnvironmentBuildView | null;
	readonly setup?: readonly RepositorySetup[] | null;
};

/** What is left out has not been read. */
export type ProjectSettings = {
	readonly secrets?: readonly PublicProjectSecret[];
	readonly network?: VmNetworkPolicy;
	readonly directPush?: boolean;
	/** Null when the project has no machine yet. */
	readonly setup?: MachineSetup | null;
};

type Settings = {
	readonly projects: Readonly<Record<string, ProjectSettings>>;
	/** Secrets every project of the account gets. */
	readonly shared: readonly PublicProjectSecret[];
};

const UNREAD: Settings = { projects: {}, shared: [] };
const NONE: ProjectSettings = {};

const useSettings = create<Settings>(() => UNREAD);

export const useProjectSettings = (projectId: string) =>
	useSettings((state) => state.projects[projectId] ?? NONE);

export const useSharedSecrets = () => useSettings((state) => state.shared);

function note(projectId: string, read: ProjectSettings) {
	// An answer that comes after signing out is nobody's.
	if (!useApp.getState().signedIn) return;
	useSettings.setState(({ projects }) => ({
		projects: { ...projects, [projectId]: { ...projects[projectId], ...read } },
	}));
}

export async function readSecrets(projectId: string) {
	const [secrets, shared] = await Promise.all([
		call<readonly PublicProjectSecret[]>("secrets", { projectId }),
		call<readonly PublicProjectSecret[]>("sharedSecrets", undefined),
	]);
	note(projectId, { secrets });
	if (useApp.getState().signedIn) useSettings.setState({ shared });
}

export const readNetwork = async (projectId: string) =>
	note(projectId, {
		network: await call<VmNetworkPolicy>("network", { projectId }),
	});

export const readSetup = async (projectId: string) =>
	note(projectId, {
		setup: await getJson<MachineSetup | null>("/api/workspaces", { projectId }),
	});

const readDirectPush = async (projectId: string) =>
	note(projectId, {
		directPush: (await call<{ allowed: boolean }>("directPush", { projectId }))
			.allowed,
	});

/** Reads each part by itself; throws the first refusal once all have answered. */
export async function readProjectSettings(projectId: string) {
	const answers = await Promise.allSettled(
		[readSecrets, readNetwork, readSetup, readDirectPush].map((read) =>
			read(projectId),
		),
	);
	const refused = answers.find((answer) => answer.status === "rejected");
	if (refused) throw refused.reason;
}

/** The value goes to the server and is kept nowhere on the phone. */
export const saveSecret = async (
	projectId: string,
	secret: {
		readonly name: string;
		readonly value: string;
		readonly kind: ProjectSecretKind;
	},
) =>
	note(projectId, {
		secrets: await call<readonly PublicProjectSecret[]>("saveSecret", {
			projectId,
			...secret,
		}),
	});

export const removeSecret = async (projectId: string, secretId: string) =>
	note(projectId, {
		secrets: await call<readonly PublicProjectSecret[]>("removeSecret", {
			projectId,
			secretId,
		}),
	});

export async function removeSharedSecret(secretId: string) {
	const shared = await call<readonly PublicProjectSecret[]>(
		"removeSharedSecret",
		{ secretId },
	);
	if (useApp.getState().signedIn) useSettings.setState({ shared });
}

export const saveNetwork = async (projectId: string, policy: VmNetworkPolicy) =>
	note(projectId, {
		network: await call<VmNetworkPolicy>("saveNetwork", { projectId, policy }),
	});

/** Shown at once; a refusal puts it back. */
export async function saveDirectPush(projectId: string, allowed: boolean) {
	note(projectId, { directPush: allowed });
	try {
		await call("saveDirectPush", { projectId, allowed });
	} catch (error) {
		note(projectId, { directPush: !allowed });
		throw error;
	}
}

export async function saveMachineSize(projectId: string, size: MachineSizeId) {
	await call("saveMachineSize", { projectId, size });
	useApp.setState(({ projects }) => ({
		projects: projects.map((project) =>
			project.id === projectId ? { ...project, machineSize: size } : project,
		),
	}));
}

/** Runs a failed setup again; one that failed on a ready project is rebuilt. */
export const retrySetup = async (projectId: string, setup: MachineSetup) =>
	note(projectId, {
		setup: await postJson<MachineSetup>("/api/workspaces/retry", {
			workspaceId: setup.id,
			mode: setup.status === "ready" ? "rebuild" : "retry",
		}),
	});

useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) useSettings.setState(UNREAD, true);
});
