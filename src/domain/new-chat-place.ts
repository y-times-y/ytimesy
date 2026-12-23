/**
 * Where a new chat goes. The person chooses it (the place, or a model of one
 * place); it shows above the box and decides the first message's place. An
 * answer that lands later (the chat's id, the account's sign-in, a model
 * list) never changes it: a message meant for a computer must not leave it.
 */
import { parseLocalRouteId } from "./local-route";

export type NewChatPlace =
	/** `deviceId` null: a computer's model is chosen, its computer is not read yet. */
	| { readonly kind: "computer"; readonly deviceId: string | null }
	| { readonly kind: "cloud" };

/** The place a picked model means; an emptied pick leaves the place as it is. */
export function placeOfPickedModel(input: {
	readonly modelId: string;
	/** The computer whose models are offered now. */
	readonly deviceId: string | null;
	readonly before: NewChatPlace | null;
}): NewChatPlace | null {
	if (!input.modelId) return input.before;
	return parseLocalRouteId(input.modelId)
		? { kind: "computer", deviceId: input.deviceId }
		: { kind: "cloud" };
}

/** The models a new chat may take or fall back to: those of the place it was given only. */
export function modelsOfPlace<Model extends { readonly id: string }>(
	place: NewChatPlace | null,
	models: readonly Model[],
	localModels: readonly Model[],
): readonly Model[] {
	return place?.kind === "computer" ? localModels : models;
}

/**
 * Whether the first message can go where the person chose, checked at the
 * send itself. False: nothing is sent and the text stays in the box.
 */
export function newChatGoesWhereChosen(input: {
	readonly place: NewChatPlace | null;
	readonly modelId: string;
	/** The computer the message would go to now, with the models it offers. */
	readonly computer: {
		readonly id: string;
		readonly models: readonly { readonly id: string }[];
	} | null;
}): boolean {
	const { place, computer, modelId } = input;
	if (!place) return true;
	const local = parseLocalRouteId(modelId) !== null;
	if (place.kind === "cloud") return !local;
	return (
		local &&
		computer !== null &&
		(place.deviceId === null || place.deviceId === computer.id) &&
		computer.models.some((model) => model.id === modelId)
	);
}

/**
 * A send that names a folder on a computer runs there or not at all: a cloud
 * model with it is a mix-up. The page and the server both refuse it.
 */
export const PLACE_WITHOUT_ITS_MODEL =
	"Choose a model on this computer. Nothing was sent.";
export function placeLacksItsModel(input: {
	readonly namesPlace: boolean;
	readonly modelId: string;
}): boolean {
	return input.namesPlace && parseLocalRouteId(input.modelId) === null;
}
