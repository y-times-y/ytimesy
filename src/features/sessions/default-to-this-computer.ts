import { parseLocalRouteId } from "#/domain/local-route";

type Model = { readonly id: string };

/**
 * The local model a new chat opens on in the desktop app, or null to leave it
 * where it is (Cloud). Only for a new chat, on this computer, when it has a
 * usable model, and when the person has not picked Cloud for this draft.
 */
export function defaultLocalModel(input: {
	readonly desktop: boolean;
	readonly newChat: boolean;
	readonly explicitCloud: boolean;
	readonly localModelChosen: boolean;
	readonly target: {
		readonly here: boolean;
		readonly disabled: boolean;
		readonly models: readonly Model[];
	} | null;
	/** The model chosen last time, if any. */
	readonly rememberedModelId?: string | null;
	/**
	 * The model of a chat that already has messages. When it is a model of a
	 * computer that is only not listed right now, it is left alone: the last
	 * model of another chat must never take its place.
	 */
	readonly keepModelId?: string | null;
	/**
	 * A computer's Super agent, from any device: it runs on that computer only,
	 * so it opens on one of that computer's models wherever it is opened.
	 */
	readonly computerSuperAgent?: boolean;
	/**
	 * A new chat in a project of one of the person's computers, from another
	 * device: the project is that computer's folder, so the chat runs there.
	 */
	readonly computerProject?: boolean;
}): string | null {
	const { target } = input;
	const anywhere =
		input.computerSuperAgent === true || input.computerProject === true;
	if (input.keepModelId && parseLocalRouteId(input.keepModelId)) return null;
	if (!(input.desktop || anywhere) || !input.newChat || input.explicitCloud)
		return null;
	if (input.localModelChosen || !(target?.here || anywhere) || !target)
		return null;
	// A Super agent is that computer's own chat: a computer closed to new chats from
	// other devices still answers it (an off one says so when it is sent to).
	if (target.disabled && input.computerSuperAgent !== true) return null;
	if (target.models.length === 0) return null;
	const remembered = target.models.find(
		(model) => model.id === input.rememberedModelId,
	);
	if (remembered) return remembered.id;
	for (const provider of ["claude-code", "codex"]) {
		const found = target.models.find(
			(model) => parseLocalRouteId(model.id)?.provider === provider,
		);
		if (found) return found.id;
	}
	return target.models[0]?.id ?? null;
}
