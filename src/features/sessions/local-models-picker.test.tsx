import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { groupLocalModels } from "#/domain/local-sources";
import { LocalModels, LocalSourceRail } from "./harness-picker";
import { ModelFavoriteButton } from "./model-favorite-button";

const models = [
	{
		id: "local/anthropic/claude-opus-5-5",
		label: "Claude Opus 5.5",
		provider: "anthropic",
	},
	{
		id: "local/claude-code/claude-opus-5-5",
		label: "Claude Opus 5.5",
		provider: "claude-code",
	},
	{ id: "local/codex/gpt-6.2-sol", label: "GPT-6.2 Sol", provider: "codex" },
	{ id: "local/xai/grok-4.7", label: "Grok 4.7", provider: "xai" },
] as const;

function list(props: Partial<Parameters<typeof LocalModels>[0]> = {}) {
	return renderToStaticMarkup(
		<LocalModels
			selectedRoute="local/claude-code/claude-opus-5-5"
			onSelect={() => {}}
			models={models}
			renderFavorite={(_id, label) => (
				<ModelFavoriteButton
					label={label}
					favorite={false}
					onToggle={() => {}}
				/>
			)}
			{...props}
		/>,
	);
}

describe("a computer's models in the picker", () => {
	it("has one section per login, headed by its plain name with a mark", () => {
		const html = list();
		const sources = [...html.matchAll(/data-local-source="([^"]+)"/g)].map(
			(match) => match[1],
		);
		expect(sources).toEqual(["claude-code", "codex", "anthropic", "xai"]);
		for (const name of ["Claude Code", "Codex", "Anthropic", "Grok"])
			expect(html).toMatch(new RegExp(`<h3[^>]*>.*${name}</h3>`));
		expect(html).not.toContain(">ChatGPT plan on this computer<");
		expect(html.match(/model-browser-caption/g)).toHaveLength(4);
		expect(html).toContain("On this computer");
		// Each head carries its mark.
		expect(html.match(/<h3[^>]*><(svg|span)/g)).toHaveLength(4);
	});

	it("names the computer in the caption when it has a name", () => {
		expect(list({ name: "Mac mini" })).toContain("On Mac mini");
	});

	it("shows the plan cell for plan logins, 'Your key' for keys, and a check on the chosen row", () => {
		const html = list();
		expect(html.match(/Included in plan/g)?.length).toBeGreaterThanOrEqual(2);
		expect(html).toContain("Your key");
		const chosen = html.match(
			/data-selected="true"[\s\S]*?<\/div>/,
		)?.[0] as string;
		expect(chosen).toContain("Claude Opus 5.5");
		expect(chosen).toContain("<svg");
		expect(chosen).toContain("model-row-check");
		expect(html.match(/data-selected="true"/g)).toHaveLength(1);
		// No price claim for key rows.
		expect(html).not.toMatch(/\$\d/);
	});

	it("keeps the favorite star on every row", () => {
		expect(list().match(/aria-label="Favorite /g)).toHaveLength(4);
	});

	it("lists only what it is given: no cloud model appears", () => {
		const html = list({ models: models.slice(0, 2) });
		expect(html).not.toContain("GPT-6.2 Sol");
		expect(html).not.toContain("Grok 4.7");
	});

	it("says so when nothing matches", () => {
		expect(list({ models: [] })).toContain("No models match.");
	});
});

describe("the rail of a computer's picker", () => {
	it("has favorites and a mark per source that exists", () => {
		const html = renderToStaticMarkup(
			<LocalSourceRail
				groups={groupLocalModels(models)}
				name="This computer"
				favoritesOnly={false}
				onFavorites={() => {}}
				selectedProvider="codex"
				onShown={() => {}}
			/>,
		);
		expect(html).toContain('aria-label="Model providers"');
		for (const label of [
			"Favorites",
			"Claude Code",
			"Codex",
			"Anthropic",
			"Grok",
		])
			expect(html).toContain(`aria-label="${label}"`);
		expect(html).not.toContain('aria-label="OpenAI"');
		expect(html).toMatch(/aria-label="Codex" aria-pressed="true"/);
	});
});
