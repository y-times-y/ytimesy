import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OFFERED_API_MODELS } from "#/domain/api-model-list";
import { AUTHOR_LABELS } from "#/domain/browse-models";
import { localRouteId } from "#/domain/local-route";
import {
	filterLocalSections,
	type LocalSectionModel,
	localSections,
} from "#/domain/local-sections";
import { LocalModels, LocalSourceRail } from "./harness-picker";
import { ModelFavoriteButton } from "./model-favorite-button";

const google = OFFERED_API_MODELS.find((model) => model.author === "google");
const openai = OFFERED_API_MODELS.find(
	(model) => model.author === "openai" && model.directId,
);
if (!google || !openai) throw new Error("catalog changed");

const plans: LocalSectionModel[] = [
	{
		id: "local/claude-code/claude-opus-5-5",
		label: "Claude Opus 5.5",
		provider: "claude-code",
	},
	{ id: "local/codex/gpt-6.2-sol", label: "GPT-6.2 Sol", provider: "codex" },
];
const openAiKey: LocalSectionModel = {
	id: localRouteId("openai", openai.directId as string),
	label: openai.label,
	provider: "openai",
};
const openRouterKey: LocalSectionModel[] = OFFERED_API_MODELS.map((model) => ({
	id: localRouteId("openrouter", model.openRouterId),
	label: model.label,
	provider: "openrouter",
}));

const queries = new QueryClient();
function list(
	models: readonly LocalSectionModel[],
	props: Partial<Parameters<typeof LocalModels>[0]> & {
		current?: string;
		grokPlan?: boolean;
	} = {},
) {
	const { current, grokPlan, ...rest } = props;
	const sections = localSections(models, { grokPlan });
	return renderToStaticMarkup(
		<QueryClientProvider client={queries}>
			<LocalModels
				selectedRoute={plans[0]?.id ?? ""}
				onSelect={() => {}}
				sections={
					current
						? sections.filter((section) => section.id === current)
						: sections
				}
				renderFavorite={(_id, label) => (
					<ModelFavoriteButton
						label={label}
						favorite={false}
						onToggle={() => {}}
					/>
				)}
				{...rest}
			/>
		</QueryClientProvider>,
	);
}

function rail(models: readonly LocalSectionModel[]) {
	return renderToStaticMarkup(
		<LocalSourceRail
			sections={localSections(models)}
			name="This computer"
			favoritesOnly={false}
			onFavorites={() => {}}
			current="codex"
			onPick={() => {}}
		/>,
	);
}

describe("the rail of a computer's picker is the cloud rail", () => {
	const html = rail(plans);

	it("has favorites, the plan sources, then every maker of the cloud picker", () => {
		const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map(
			(match) => match[1],
		);
		expect(labels).toEqual([
			"Model providers",
			"Favorites",
			"Claude Code",
			"Codex",
			...[...new Set(OFFERED_API_MODELS.map((model) => model.author))].map(
				(author) => AUTHOR_LABELS[author] ?? author,
			),
		]);
		expect(html).toMatch(/aria-label="Codex" aria-pressed="true"/);
	});

	it("dims a maker without a key and marks it with a lock; plan sources have none", () => {
		expect(html).toMatch(/data-locked="true"[^>]*aria-label="Google"/);
		expect(html.match(/model-provider-lock/g)?.length).toBe(
			localSections(plans).filter((section) => section.locked).length,
		);
		expect(html).not.toMatch(/data-locked="true"[^>]*aria-label="Codex"/);
	});

	it("unlocks every maker once an OpenRouter key serves them", () => {
		expect(rail([...plans, ...openRouterKey])).not.toContain(
			"model-provider-lock",
		);
	});
});

describe("a locked maker", () => {
	const html = list(plans, { current: "google", onAddKey: () => {} });

	it("shows the same head and rows, dimmed and not selectable", () => {
		expect(html).toMatch(/<h3[^>]*>.*Google<\/h3>/);
		expect(html).toContain(google.label);
		expect(html).toContain('data-locked="true"');
		expect(html).toContain('aria-disabled="true"');
		expect(html).toContain("Add a key to use this");
		expect(html).not.toContain("data-model-option");
		expect(html).not.toContain('aria-label="Favorite ');
		// The same catalog price cell as the web picker.
		expect(html).toMatch(/\$\d/);
	});

	it("leads with one 'Add a key' action", () => {
		expect(html.match(/Add a key<\/span>/g)).toHaveLength(1);
	});

	it("says where to add the key when this app cannot (another computer)", () => {
		const remote = list(plans, { current: "google", name: "Mac mini" });
		expect(remote).not.toContain("model-picker-addkey");
		expect(remote).toContain("Add a key on Mac mini");
	});
});

describe("Grok without a sign-in on this computer", () => {
	const grok = (grokSignIn?: Parameters<typeof LocalModels>[0]["grokSignIn"]) =>
		list(plans, { current: "x-ai", onAddKey: () => {}, grokSignIn });

	it("says why in one line and signs in from the list; a key still works too", () => {
		const html = grok({ status: "signed-out" });
		expect(html).toContain("Signed out on this computer");
		expect(html).toContain("Sign in with Grok");
		expect(html).toContain("Add a key</span>");
		expect(html).toContain("Sign in to use this");
		expect(html).not.toContain("Needs a key");
		expect(grok({ status: "ready" })).toContain(
			"Not signed in on this computer",
		);
	});

	it("shows the code to approve while it waits, and why it failed", () => {
		const html = grok({
			status: "pending",
			userCode: "ABCD-1234",
			verificationUrl: "https://accounts.x.ai/device",
		});
		expect(html).toContain("ABCD-1234");
		expect(html).toContain('href="https://accounts.x.ai/device"');
		expect(html).not.toContain("Sign in with Grok");
		const failed = grok({ status: "failed", message: "The code expired." });
		expect(failed).toContain("The code expired.");
		expect(failed).toContain("Sign in with Grok");
	});

	it("is as before in an older app, and for every other maker", () => {
		expect(grok()).toContain("Needs a key");
		expect(grok()).not.toContain("Sign in with Grok");
		expect(
			list(plans, {
				current: "google",
				onAddKey: () => {},
				grokSignIn: { status: "ready" },
			}),
		).not.toContain("Sign in with Grok");
	});
});

describe("Grok on the person's plan", () => {
	const grok = OFFERED_API_MODELS.find((model) => model.author === "x-ai");
	const xai: LocalSectionModel = {
		id: localRouteId("xai", grok?.directId as string),
		label: grok?.label as string,
		provider: "xai",
	};
	const shown = (models: readonly LocalSectionModel[], grokPlan?: boolean) =>
		list(models, { current: "x-ai", grokPlan });

	it("says it uses the Grok plan, with no price and no key", () => {
		const html = shown([...plans, xai], true);
		expect(html).toContain("Using your Grok plan");
		expect(html).toContain("In plan");
		expect(html).not.toContain("xAI key");
		expect(html).not.toContain("with your key");
		expect(html).not.toContain("Billed to your own key");
	});

	it("keeps the key's words and prices for an xAI key, and in an app that does not say which it is", () => {
		for (const grokPlan of [false, undefined]) {
			const html = shown([...plans, xai], grokPlan);
			expect(html).toContain("Using your xAI key");
			expect(html).toContain("with your key");
			expect(html).not.toContain("In plan");
		}
	});

	it("leaves Grok through an OpenRouter key a key's", () => {
		const html = shown([...plans, ...openRouterKey], true);
		expect(html).toContain("Using your OpenRouter key");
		expect(html).not.toContain("In plan");
	});
});

describe("a maker a key serves", () => {
	it("is selectable through its own key", () => {
		const html = list([...plans, openAiKey], { current: "openai" });
		expect(html).toContain("Using your OpenAI key");
		expect(html).toContain("Billed to your own key");
		expect(html).toContain(`aria-label="Favorite ${openai.label}"`);
		const section = localSections([...plans, openAiKey]).find(
			(candidate) => candidate.id === "openai",
		);
		expect(section?.rows.find((row) => row.label === openai.label)?.route).toBe(
			openAiKey.id,
		);
	});

	it("is served by an OpenRouter key for every maker", () => {
		const html = list([...plans, ...openRouterKey], { current: "google" });
		expect(html).toContain("Using your OpenRouter key");
		expect(html).not.toContain('aria-disabled="true"');
		expect(html).not.toContain("model-picker-addkey");
	});

	it("becomes selectable when a key appears", () => {
		const before = localSections(plans).find((s) => s.id === "google");
		const after = localSections([...plans, ...openRouterKey]).find(
			(s) => s.id === "google",
		);
		expect(before?.locked).toBe(true);
		expect(before?.rows.every((row) => row.route === null)).toBe(true);
		expect(after?.locked).toBe(false);
		expect(after?.rows.every((row) => row.route?.startsWith("local/"))).toBe(
			true,
		);
	});

	it("never lists a cloud route", () => {
		for (const section of localSections([
			...plans,
			openAiKey,
			...openRouterKey,
		]))
			for (const row of section.rows)
				if (row.route) expect(row.route).toMatch(/^local\//);
	});
});

describe("plan sources", () => {
	it("show the plan cell, a check on the chosen row, and the computer's name", () => {
		const html = list(plans, { current: "claude-code", name: "Mac mini" });
		expect(html).toContain("Included in plan");
		expect(html).toContain("On Mac mini");
		const chosen = html.match(
			/data-selected="true"[\s\S]*?<\/div>/,
		)?.[0] as string;
		expect(chosen).toContain("Claude Opus 5.5");
		expect(chosen).toContain("model-row-check");
	});

	it("are absent when the computer does not have them", () => {
		expect(
			localSections([openAiKey]).map((section) => section.id),
		).not.toContain("codex");
	});
});

describe("search and favorites", () => {
	const sections = localSections([...plans, openAiKey]);

	it("a search spans every maker, locked ones included", () => {
		const found = filterLocalSections(sections, { search: google.label });
		expect(found.map((section) => section.id)).toEqual(["google"]);
		expect(found[0]?.locked).toBe(true);
		expect(found[0]?.rows.every((row) => row.route === null)).toBe(true);
	});

	it("a maker's name finds its models", () => {
		expect(
			filterLocalSections(sections, { search: "anthropic" }).map((s) => s.id),
		).toContain("anthropic");
	});

	it("favorites keep only usable models", () => {
		const found = filterLocalSections(sections, {
			search: "",
			favorite: () => true,
		});
		expect(found.every((section) => !section.locked)).toBe(true);
		expect(found.flatMap((section) => section.rows).every((r) => r.route)).toBe(
			true,
		);
	});

	it("says so when nothing matches", () => {
		expect(
			list(plans, {
				sections: filterLocalSections(sections, { search: "zzzz" }),
			}),
		).toContain("No models match.");
	});
});
