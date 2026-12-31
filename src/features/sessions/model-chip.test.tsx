import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentMarkdown } from "./agent-markdown-renderer";

const chips = (text: string, streaming = false) =>
	[
		...renderToStaticMarkup(
			<AgentMarkdown text={text} streaming={streaming} />,
		).matchAll(/class="model-chip"><svg.*?<\/svg><span>(.*?)<\/span><\/span>/g),
	].map(([, name]) => (name ?? "").split(/<[^>]*>/).join(""));

it("draws a model named in a reply with its logo, in bold and in lists too", () => {
	expect(
		chips(
			"- Refunds on **GPT-6.3 Astra**, high reasoning\n- Load test on Grok 4.7",
		),
	).toEqual(["GPT-6.3 Astra", "Grok 4.7"]);
});

it("draws it while the reply is still being written", () => {
	expect(chips("Working on Opus 5.6 now", true)).toHaveLength(1);
});

it("leaves code, links and a bare family name as they are", () => {
	expect(
		chips(
			"`Claude Opus 5.6` and [Grok 4.7](https://x.ai) and Claude\n\n```\nGPT-6 Luna\n```",
		),
	).toEqual([]);
});
