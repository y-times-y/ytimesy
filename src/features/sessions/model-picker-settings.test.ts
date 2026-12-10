import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sessionModelsFromListed } from "./model-capabilities";
import { ModelPickerSettings } from "./model-picker-settings";

function settings(
	contextWindow:
		| { standard: number; alternate: number; note?: string }
		| undefined,
	alternateContext: boolean,
) {
	const [model] = sessionModelsFromListed([
		{
			id: "m",
			label: "Model",
			...(contextWindow ? { contextWindow } : {}),
		},
	]);
	return renderToStaticMarkup(
		createElement(ModelPickerSettings, {
			model: model as NonNullable<typeof model>,
			speed: "",
			alternateContext,
			onAlternateContextChange: () => {},
		}),
	);
}

describe("reasoning", () => {
	it("is not a row here: the model card carries it", () => {
		const [model] = sessionModelsFromListed([
			{
				id: "m",
				label: "Model",
				reasoning: { levels: [{ id: "low" }, { id: "high" }] },
			} as never,
		]);
		const html = renderToStaticMarkup(
			createElement(ModelPickerSettings, {
				model: model as NonNullable<typeof model>,
				speed: "",
			}),
		);
		expect(html).not.toContain("Reasoning");
	});
});

describe("context window row", () => {
	it("shows the chosen window where the route offers a second one", () => {
		const option = {
			standard: 1_050_000,
			alternate: 272_000,
			note: "Stays under the 272K price tier",
		};
		const standard = settings(option, false);
		expect(standard).toContain("<span>Context</span>");
		expect(standard).toContain('aria-label="Context window"');
		expect(standard).toContain("1.05M");
		expect(settings(option, true)).toContain("272K");
	});
	it("shows no row for a model without a second window", () => {
		expect(settings(undefined, false)).not.toContain("Context");
	});
});

describe("reasoning", () => {
	it("is not repeated in the menu: the model card's slider is the only control", () => {
		expect(settings(undefined, false)).not.toMatch(/Reasoning/);
	});
});

describe("speed row", () => {
	function speedHtml(speeds: readonly { id: "fast" }[]) {
		const [model] = sessionModelsFromListed([
			{ id: "m", label: "Model", ...(speeds.length ? { speeds } : {}) },
		]);
		return renderToStaticMarkup(
			createElement(ModelPickerSettings, {
				model: model as NonNullable<typeof model>,
				speed: "",
				onSpeedChange: () => {},
			}),
		);
	}
	it("stays for a model with no faster mode, so the picker keeps its shape", () => {
		const html = speedHtml([]);
		expect(html).toContain("Speed");
		expect(html).toContain("Standard only");
	});
	it("is a choice for a model that has one", () => {
		const html = speedHtml([{ id: "fast" }]);
		expect(html).toContain("Speed");
		expect(html).not.toContain("Standard only");
	});
	it("is not shown where the route sets no speed at all", () => {
		const [model] = sessionModelsFromListed([{ id: "m", label: "Model" }]);
		const html = renderToStaticMarkup(
			createElement(ModelPickerSettings, {
				model: model as NonNullable<typeof model>,
				speed: "",
			}),
		);
		expect(html).not.toContain("Speed");
	});
});
