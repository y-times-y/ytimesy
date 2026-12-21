import type { ApiModelSpeedId } from "./api-model-list";
import { parseLocalRevision } from "./local-route";

/** What an API-key turn asked for beyond its model; absent fields use the model's defaults. */
export type ApiTurnSettings = {
	readonly reasoning?: string;
	readonly speed?: ApiModelSpeedId;
	/** The route's alternate context window (context-window-option.ts); absent is the standard one. */
	readonly alternateContext?: true;
	/** The sender's page shows next message suggestions (next-suggestion.ts). */
	readonly suggest?: true;
};

/** Stored settings, keeping only values a turn can use. */
export function apiTurnSettings(value: unknown): ApiTurnSettings {
	if (!value || typeof value !== "object") return {};
	const { reasoning, speed, alternateContext, suggest } = value as Record<
		string,
		unknown
	>;
	return {
		...(typeof reasoning === "string" && reasoning ? { reasoning } : {}),
		...(speed === "fast" || speed === "ultrafast" ? { speed } : {}),
		...(alternateContext === true ? { alternateContext } : {}),
		...(suggest === true ? { suggest } : {}),
	};
}

/**
 * A local turn on the ChatGPT plan runs in Fast mode when the turn asked for
 * it: those routes carry no subscription revision, so the setting is read
 * here. Only the plan's own provider has a fast tier.
 */
export function localTurnUsesFast(
	revision: string | null | undefined,
	settings: ApiTurnSettings,
): boolean {
	return (
		settings.speed === "fast" &&
		parseLocalRevision(revision)?.provider === "codex"
	);
}
