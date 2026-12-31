import { parseLocalRouteId } from "#/domain/local-route";
import { machineSpecText } from "#/domain/machine-size";
import { modelBaseId, modelDisplayName } from "#/domain/model-display";
import type { Project } from "#/domain/projects";
import { chatRunsOnComputer, type SidebarChat } from "#/domain/sidebar-chats";
import { threadLabel } from "#/domain/thread-label";
import { modelLogoProvider } from "../sessions/model-provider-logo";
import type { ThreadCardData } from "./thread-hover-card";

/**
 * The model row of a thread card: the name, the full id for its tooltip and
 * the maker whose mark is drawn. A chat on this computer names its model as a
 * route ("local/claude-code/claude-sonnet-5-5", "local/codex/gpt-6.1-sol"):
 * its login's vendor is the mark and its encoded id is read back. Null when
 * the id is blank or names no model: the card then shows no row, never a
 * wrong model.
 */
export function threadCardModel(
	modelId: string | null | undefined,
): { name: string; title: string; provider: string } | null {
	const id = modelId?.trim();
	if (!id) return null;
	if (id.startsWith("local/")) {
		const route = parseLocalRouteId(id);
		if (!route) return null;
		return {
			name: modelDisplayName(route.modelId),
			title: id,
			provider: modelLogoProvider(id),
		};
	}
	return {
		name: modelDisplayName(id),
		title: id,
		provider: modelLogoProvider(modelBaseId(id)),
	};
}

/**
 * What the card beside a thread row shows, from what the row already holds.
 * A local-only chat has a folder group for a project: it shows "This computer"
 * and never a cloud machine.
 */
export function threadCardData(input: {
	readonly chat: SidebarChat;
	readonly project: Project;
	readonly projectName: string | null;
	readonly status: ThreadCardData["status"];
	readonly projectColor: string;
}): ThreadCardData {
	const { chat, project } = input;
	const onComputer = chatRunsOnComputer(chat);
	return {
		id: threadLabel(input.projectName, chat),
		title: chat.title,
		projectName: input.projectName,
		projectColor: input.projectColor,
		status: input.status,
		model: chat.listedModelId?.trim() || null,
		// A chat on a computer has no cloud machine, whatever workspace it once had.
		computer: onComputer,
		cloud: !onComputer && Boolean(chat.workspaceId),
		machine:
			!onComputer && chat.workspaceId
				? machineSpecText(chat.machineSize ?? project.machineSize)
				: null,
		pullRequest: chat.pr ?? null,
	};
}
