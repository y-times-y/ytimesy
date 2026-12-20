/**
 * The page's changes to a project's Super agents on this computer
 * (src/domain/super-agents.ts): add one, rename it, change its role or its
 * ask-first switch, move it, remove it. Every answer is the project's list
 * after the change, so the page draws it without another read.
 */
import {
	addSuperAgentInput,
	moveSuperAgentInput,
	type SuperAgentAnswer,
	type SuperAgentChange,
	updateSuperAgentInput,
} from "../../../../../src/domain/super-agents.ts";

export type { SuperAgentAnswer, SuperAgentChange };

import type { ChatStore } from "./store.ts";

/** What a closed store answers. */
export const SUPER_AGENT_OFF: SuperAgentAnswer = {
	ok: false,
	message: "This computer's chats are not open.",
};

const projectId = (value: unknown) =>
	typeof value === "string" && /^local-[0-9a-f]{16}$/.test(value)
		? value
		: null;

/** A change from the page, checked; null for anything else. */
export function parseSuperAgentChange(value: unknown): SuperAgentChange | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	switch (raw.action) {
		case "add": {
			const project = projectId(raw.projectId);
			const parsed = addSuperAgentInput.safeParse({
				name: raw.name,
				role: raw.role,
			});
			return project && parsed.success
				? {
						action: "add",
						projectId: project,
						name: parsed.data.name,
						...(parsed.data.role ? { role: parsed.data.role } : {}),
					}
				: null;
		}
		case "update": {
			const parsed = updateSuperAgentInput.safeParse({
				id: raw.id,
				name: raw.name,
				role: raw.role,
				askFirst: raw.askFirst,
			});
			return parsed.success ? { action: "update", ...parsed.data } : null;
		}
		case "move": {
			const parsed = moveSuperAgentInput.safeParse(raw);
			return parsed.success ? { action: "move", ...parsed.data } : null;
		}
		case "remove":
			return typeof raw.id === "string" && raw.id.length <= 64
				? { action: "remove", id: raw.id }
				: null;
		case "archive":
		case "restore":
			return typeof raw.id === "string" && raw.id.length <= 64
				? { action: raw.action, id: raw.id }
				: null;
		default:
			return null;
	}
}

export function applySuperAgentChange(
	store: ChatStore,
	change: SuperAgentChange,
): SuperAgentAnswer {
	const projectOf = (id: string) =>
		store
			.localProjects()
			.find((project) => project.superAgents.some((agent) => agent.id === id));
	const listOf = (id: string | undefined) =>
		store.localProjects().find((project) => project.id === id)?.superAgents ??
		[];
	try {
		switch (change.action) {
			case "add":
				store.addLocalSuperAgent(change.projectId, change);
				return { ok: true, superAgents: listOf(change.projectId) };
			case "update": {
				const project = projectOf(change.id);
				if (!store.updateLocalSuperAgent(change.id, change))
					return { ok: false, message: "That Super agent is gone." };
				return { ok: true, superAgents: listOf(project?.id) };
			}
			case "move": {
				const project = projectOf(change.id);
				store.moveLocalSuperAgent(change.id, change.direction);
				return { ok: true, superAgents: listOf(project?.id) };
			}
			case "remove": {
				const project = projectOf(change.id);
				if (!store.removeLocalSuperAgent(change.id))
					return {
						ok: false,
						message: "The project's first Super agent stays.",
					};
				return { ok: true, superAgents: listOf(project?.id) };
			}
			case "archive": {
				const project = projectOf(change.id);
				if (!store.archiveLocalSuperAgent(change.id))
					return {
						ok: false,
						message: "The computer's first Super agent stays.",
					};
				return { ok: true, superAgents: listOf(project?.id) };
			}
			case "restore": {
				const projectId = store.restoreLocalSuperAgent(change.id);
				if (!projectId)
					return { ok: false, message: "That Super agent is not archived." };
				return { ok: true, superAgents: listOf(projectId) };
			}
		}
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : "Not changed.",
		};
	}
}
