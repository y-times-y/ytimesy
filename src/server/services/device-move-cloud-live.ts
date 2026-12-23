import {
	abortMove,
	cloudChatForComputer,
	cloudChatProject,
	commitMove,
	deleteCloudChatAfterCopy,
	finishMovedTurn,
	projectOfRepository,
	stageMoveItems,
} from "../adapters/device-move-cloud";
import { noteSessionsChanged } from "../adapters/list-change-notes";
import { assertCloudConsent } from "../adapters/training-consent";
import { workspaceForProject } from "../adapters/workspaces";
import type { DeviceMovePorts } from "./device-move-cloud";
import {
	saveAccountWideSecret,
	saveVisibleProjectSecret,
} from "./project-secrets";

/** The live ports of a move: the database, the account's consent and the repository's project. */
export function liveDeviceMovePorts(): DeviceMovePorts {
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
		deleteChat: deleteCloudChatAfterCopy,
		notify: (userId, projectId) => noteSessionsChanged(userId, projectId),
	};
}
