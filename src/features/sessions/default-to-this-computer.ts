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
}): string | null {
	const { target } = input;
	if (input.keepModelId && parseLocalRouteId(input.keepModelId)) return null;
	if (!input.desktop || !input.newChat || input.explicitCloud) return null;
	if (input.localModelChosen || !target?.here || target.disabled) return null;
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
