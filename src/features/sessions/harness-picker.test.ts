import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import icons from "../../domain/model-provider-icons.json";
import { HarnessPicker } from "./harness-picker";
import { sessionModelsFromListed } from "./model-capabilities";

/** The picker reads cloud usage with react-query. */
function picker(props: ComponentProps<typeof HarnessPicker>) {
	return createElement(
		QueryClientProvider,
		{ client: new QueryClient() },
		createElement(HarnessPicker, props),
	);
}

describe("model picker trigger", () => {
	const props = {
		harnessId: "codex" as const,
		onHarnessIdChange: () => {},
		onModelIdChange: () => {},
		modelsEnabled: false,
	};
	it("shows the listed model even while disconnected", () => {
		const html = renderToStaticMarkup(
			picker({
				...props,
				models: sessionModelsFromListed([
					{ id: "test-model", label: "Listed model" },
				]),
				modelId: "test-model",
			}),
		);
		expect(html).toContain("<span>Listed model</span>");
	});
	it("does not present a provider name as a selected model", () => {
		const html = renderToStaticMarkup(
			picker({
				...props,
				models: [],
				modelId: "",
			}),
		);
		expect(html).toContain("<span>Select model</span>");
		expect(html).not.toContain("<span>Codex</span>");
	});
});

describe("model picker trigger while the selection or the models are not known yet", () => {
	const base = {
		harnessId: "api" as const,
		onHarnessIdChange: () => {},
		onModelIdChange: () => {},
		modelsEnabled: true,
		models: [],
	};
	const openRouterBody =
		(icons as Record<string, { body: string }>).openrouter?.body ?? "";

	it("never shows another provider's logo (OpenRouter) before a model is known", () => {
		expect(openRouterBody.length).toBeGreaterThan(10);
		for (const modelId of ["", "not-a-route-id"]) {
			const html = renderToStaticMarkup(
				picker({ ...base, modelId, catalogStatus: "loading" }),
			);
			expect(html).not.toContain(openRouterBody);
			// A neutral placeholder, not a provider mark and not "Select model" yet.
			expect(html).toContain("harness-select-skeleton");
			expect(html).not.toContain("Select model");
		}
	});

	it("shows the saved model's own logo and name at once, before the model list loads", () => {
		const html = renderToStaticMarkup(
			picker({
				...base,
				modelId: "claude-code/claude-sonnet-5-5",
				catalogStatus: "loading",
			}),
		);
		expect(html).not.toContain(openRouterBody);
		expect(html).toContain("Claude Sonnet 5.5");
		expect(html).not.toContain("harness-select-skeleton");
	});

	it("says Select model only once the catalog has loaded and nothing is selected", () => {
		const html = renderToStaticMarkup(
			picker({ ...base, modelId: "", catalogStatus: "ready" }),
		);
		expect(html).toContain("Select model");
		expect(html).not.toContain(openRouterBody);
	});
});
