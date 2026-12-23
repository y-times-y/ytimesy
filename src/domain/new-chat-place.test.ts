import { describe, expect, it } from "vitest";
import {
	modelsOfPlace,
	type NewChatPlace,
	newChatGoesWhereChosen,
	placeLacksItsModel,
	placeOfPickedModel,
} from "./new-chat-place";

const HAIKU = "local/claude-code/claude-haiku-5-5";
const GPT = "gpt-6.3-astra";
const mac = { id: "mac", models: [{ id: HAIKU }] };
const here: NewChatPlace = { kind: "computer", deviceId: "mac" };

describe("where a new chat's first message goes", () => {
	it.each([
		["the picked model on the picked computer", here, HAIKU, mac, true],
		["a cloud model after This computer", here, GPT, mac, false],
		["no model after This computer", here, "", mac, false],
		["the computer gone", here, HAIKU, null, false],
		["another computer", here, HAIKU, { ...mac, id: "other" }, false],
		[
			"a model it stopped offering",
			here,
			HAIKU,
			{ id: "mac", models: [] },
			false,
		],
		["Cloud on a cloud model", { kind: "cloud" }, GPT, mac, true],
		["a computer's model after Cloud", { kind: "cloud" }, HAIKU, mac, false],
		["nothing chosen", null, GPT, mac, true],
	] as const)("%s", (_, place, modelId, computer, goes) => {
		expect(newChatGoesWhereChosen({ place, modelId, computer })).toBe(goes);
	});

	it("follows the picked model's place, and keeps it when the pick is emptied", () => {
		const pick = (modelId: string) =>
			placeOfPickedModel({ modelId, deviceId: "mac", before: here });
		expect(pick(HAIKU)).toEqual(here);
		expect(pick(GPT)).toEqual({ kind: "cloud" });
		expect(pick("")).toEqual(here);
	});

	it("falls back only to a model of the chosen place", () => {
		const cloud = [{ id: GPT }];
		expect(modelsOfPlace(here, cloud, mac.models)).toEqual(mac.models);
		expect(modelsOfPlace({ kind: "cloud" }, cloud, mac.models)).toEqual(cloud);
	});

	it("refuses a computer's folder with a cloud model", () => {
		expect(placeLacksItsModel({ namesPlace: true, modelId: GPT })).toBe(true);
		expect(placeLacksItsModel({ namesPlace: true, modelId: HAIKU })).toBe(
			false,
		);
		expect(placeLacksItsModel({ namesPlace: false, modelId: GPT })).toBe(false);
	});
});
