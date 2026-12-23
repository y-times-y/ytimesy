import {
	abortMove,
	cloudChatForComputer,
	cloudChatProject,
	commitMove,
	finishMovedTurn,
	keepChatOnComputer,
	machineOfChat,
	projectOfRepository,
	stageMoveItems,
} from "../adapters/device-move-cloud";
import { noteSessionsChanged } from "../adapters/list-change-notes";
import { assertCloudConsent } from "../adapters/training-consent";
import { workspaceForProject } from "../adapters/workspaces";
import type { DeviceMovePorts } from "./device-move-cloud";
import { chatMachineWork, removeChatMachine } from "./moved-chat-machine";
import {
	saveAccountWideSecret,
	saveVisibleProjectSecret,
} from "./project-secrets";
import type { WorkspaceMachines } from "./workspace-machines";

/** The live ports of a move: the database, the account's consent and the repository's project. */
export function liveDeviceMovePorts(
	machines: (() => WorkspaceMachines) | undefined,
): DeviceMovePorts {
	return {
		consent: async (userId) => {
			try {
				await assertCloudConsent({ userId, desktop: true, toCloud: true });
				return true;
			} catch (error) {
				// Only the consent refusal means "not answered"; anything else is a failure.
				if (error instanceof Response) return false;
				throw error;
			}
		},
		stage: stageMoveItems,
		commit: commitMove,
		finish: finishMovedTurn,
		abort: abortMove,
		projectForRepository: async (userId, repository) => {
			// The user's own project of that repository, when there is one: no GitHub call.
			const existing = await projectOfRepository(userId, repository);
			if (existing) return { projectId: existing };
			// Otherwise the same finding or making of a project the CLI's import uses.
			const { createImportProject } = await import("./local-import");
			try {
				return {
					projectId: (
						await createImportProject({ userId } as never, {
							folder: "/",
							repository,
						})
					).projectId,
				};
			} catch (error) {
				// The import code throws a Response with the person's message.
				throw new Error(
					error instanceof Response
						? await error.text()
						: "ytimesy could not make a project of that repository.",
				);
			}
		},
		workspaceForProject: async (userId, projectId) => {
			const workspace = await workspaceForProject(userId, projectId);
			return workspace ? { id: workspace.id } : null;
		},
		chatProject: cloudChatProject,
		saveSecret: async ({ userId, projectId, scope, ...secret }) => {
			if (scope === "account")
				await saveAccountWideSecret({ userId, ...secret });
			else await saveVisibleProjectSecret({ userId, projectId, ...secret });
		},
		read: cloudChatForComputer,
		machineWork: async (userId, chatId) => {
			const machine = await machineOfChat(userId, chatId);
			// A host that reaches no machines cannot say what is on one.
			if (!machine || !machines) return { ok: false, found: [] };
			return chatMachineWork(machines(), machine);
		},
		clearMachine: async (userId, chatId) => {
			const machine = await machineOfChat(userId, chatId);
			if (!machine?.onComputer) return { ok: true };
			if (!machines) return { ok: false, found: [] };
			return removeChatMachine(machines(), machine);
		},
		returnChat: keepChatOnComputer,
		notify: (userId, projectId) => noteSessionsChanged(userId, projectId),
	};
}
