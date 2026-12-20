import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import {
	addSuperAgentInput,
	moveSuperAgentInput,
	type SuperAgentAnswer,
	updateSuperAgentInput,
} from "#/domain/super-agents";
import {
	addSuperAgent,
	listSuperAgents,
	moveSuperAgentRank,
	removeSuperAgent,
	restoreSuperAgent,
	superAgentById,
	updateSuperAgent,
} from "#/server/adapters/super-agents";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";

/**
 * A cloud project's Super agents (src/domain/super-agents.ts). Every answer
 * is the project's list after the change, the same shape the desktop app
 * answers for a project of a computer.
 */

const changeInput = z.discriminatedUnion("action", [
	addSuperAgentInput.extend({
		action: z.literal("add"),
		projectId: z.uuid(),
	}),
	updateSuperAgentInput.extend({ action: z.literal("update") }),
	moveSuperAgentInput.extend({ action: z.literal("move") }),
	z.object({ action: z.literal("remove"), id: z.string().min(1).max(64) }),
	z.object({ action: z.literal("archive"), id: z.string().min(1).max(64) }),
	z.object({ action: z.literal("restore"), id: z.string().min(1).max(64) }),
]);

export const changeSuperAgentFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => changeInput.parse(data))
	.handler(async ({ data }): Promise<SuperAgentAnswer> => {
		requireSameOrigin(getRequest());
		const user = await requireUser(getRequest().headers);
		const projectOf = async (id: string) =>
			(await superAgentById(user.id, id))?.projectId ?? null;
		const list = async (projectId: string | null) => ({
			ok: true as const,
			superAgents: projectId ? await listSuperAgents(user.id, projectId) : [],
		});
		try {
			switch (data.action) {
				case "add":
					await addSuperAgent(user.id, data.projectId, data);
					return list(data.projectId);
				case "update": {
					const { action: _action, ...patch } = data;
					await updateSuperAgent(user.id, patch);
					return list(await projectOf(data.id));
				}
				case "move":
					await moveSuperAgentRank(user.id, data);
					return list(await projectOf(data.id));
				case "remove": {
					const projectId = await projectOf(data.id);
					if (!(await removeSuperAgent(user.id, data.id)))
						return {
							ok: false,
							message: "The project's first Super agent stays.",
						};
					return list(projectId);
				}
				case "archive": {
					// The primary too: its row leaves and its history stays; nothing makes a new one.
					const projectId = await projectOf(data.id);
					if (!projectId)
						return { ok: false, message: "That Super agent is gone." };
					const { archiveOwned } = await import("#/server/services/archive");
					await archiveOwned(user.id, "chat", data.id);
					return list(projectId);
				}
				case "restore": {
					const restored = await restoreSuperAgent(user.id, data.id);
					return list(restored.projectId);
				}
			}
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : "Not changed.",
			};
		}
	});
