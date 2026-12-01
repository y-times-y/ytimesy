import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocalModels } from "./harness-picker";

describe("a computer's models in the picker", () => {
	it("groups them by the login that provides them and names the source", () => {
		const html = renderToStaticMarkup(
			<LocalModels
				name="Mac mini"
				selectedRoute=""
				onSelect={() => {}}
				models={[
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
					{
						id: "local/codex/gpt-6.2-sol",
						label: "GPT-6.2 Sol",
						provider: "codex",
					},
				]}
			/>,
		);
		expect(html).toContain("Mac mini");
		const sources = [...html.matchAll(/data-local-source="([^"]+)"/g)].map(
			(match) => match[1],
		);
		expect(sources).toEqual(["claude-code", "codex", "anthropic"]);
		expect(html).toContain("Claude Code on this computer");
		expect(html).toContain("ChatGPT plan on this computer");
		expect(html).toContain("Your Anthropic key");
	});
});
