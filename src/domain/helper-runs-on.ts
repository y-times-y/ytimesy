import { listedModelDisplayName } from "./listed-model";
import { parseLocalRouteId } from "./local-route";
import { modelBaseId, modelDisplayName } from "./model-display";

/** A reasoning level as a person reads it: "Extra high". */
export function reasoningLevelLabel(id: string): string {
	if (id === "xhigh") return "Extra high";
	return id
		.replace(/[_-]+/g, " ")
		.replace(/^./, (letter) => letter.toUpperCase());
}

/** A route id's model by name; a text that already is a name stays. */
export function namedModel(model: string) {
	if (/\s/.test(model)) return model;
	const id = parseLocalRouteId(model)?.modelId ?? model;
	const listed = listedModelDisplayName(id);
	return listed && listed !== modelBaseId(id) ? listed : modelDisplayName(id);
}

/** What a helper runs on, for its row and cards: "GPT-6 Luna · Low". */
export function helperRunsOn(helper: {
	readonly listedModelId?: string | null;
	readonly reasoning?: string;
}): string | undefined {
	if (!helper.listedModelId) return undefined;
	return [
		namedModel(helper.listedModelId),
		helper.reasoning ? reasoningLevelLabel(helper.reasoning) : "",
	]
		.filter(Boolean)
		.join(" · ");
}
