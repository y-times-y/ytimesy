import { describe, expect, it } from "vitest";
import { modPageDocument } from "./mod-frame";
import {
	MAX_BLOCKS_PER_REPLY,
	parseDirectiveAttributes,
	replyRenderersInstructions,
	replyRenderersOf,
	splitReplyBlocks,
} from "./mod-reply-blocks";

const names = {
	fences: new Set(["chart"]),
	directives: new Set(["kanban"]),
};

describe("splitReplyBlocks", () => {
	it("leaves a reply as one Markdown segment when no mod draws blocks", () => {
		const text = "Here:\n```chart\n{}\n```";
		expect(
			splitReplyBlocks(text, { fences: new Set(), directives: new Set() }),
		).toEqual([{ kind: "markdown", text }]);
		expect(splitReplyBlocks("Just prose.", names)).toEqual([
			{ kind: "markdown", text: "Just prose." },
		]);
	});

	it("cuts out a fenced block a mod draws, keeping the text around it", () => {
		const text = 'Builds this week:\n\n```chart\n{"a":1}\n```\n\nMostly green.';
		expect(splitReplyBlocks(text, names)).toEqual([
			{ kind: "markdown", text: "Builds this week:\n" },
			{
				kind: "block",
				via: "fence",
				name: "chart",
				body: '{"a":1}',
				attributes: {},
				raw: '```chart\n{"a":1}\n```',
			},
			{ kind: "markdown", text: "\nMostly green." },
		]);
	});

	it("cuts out a directive with its attributes, and code fences inside it stay its own", () => {
		const text = [
			':::kanban{title="Sprint 12" columns="3"}',
			"Todo | Write docs",
			"```",
			":::",
			"```",
			":::",
			"After.",
		].join("\n");
		const segments = splitReplyBlocks(text, names);
		expect(segments[0]).toMatchObject({
			kind: "block",
			via: "directive",
			name: "kanban",
			attributes: { title: "Sprint 12", columns: "3" },
			body: "Todo | Write docs\n```\n:::\n```",
		});
		expect(segments[1]).toEqual({ kind: "markdown", text: "After." });
	});

	it("keeps code and other languages as Markdown, even a renderer's name inside another fence", () => {
		const text = "````md\n```chart\n{}\n```\n````\n```ts\nconst a = 1;\n```";
		expect(splitReplyBlocks(text, names)).toEqual([{ kind: "markdown", text }]);
	});

	it("keeps a block that is not closed yet as text (a reply still streaming)", () => {
		expect(splitReplyBlocks("Look:\n```chart\n{", names)).toEqual([
			{ kind: "markdown", text: "Look:\n```chart\n{" },
		]);
		expect(splitReplyBlocks(":::kanban\nTodo | A", names)).toEqual([
			{ kind: "markdown", text: ":::kanban\nTodo | A" },
		]);
	});

	it("leaves directives no mod draws as text", () => {
		const text = ":::note\nhi\n:::";
		expect(splitReplyBlocks(text, names)).toEqual([{ kind: "markdown", text }]);
	});

	it("draws a bounded number of blocks", () => {
		const text = Array.from(
			{ length: MAX_BLOCKS_PER_REPLY + 2 },
			() => "```chart\n{}\n```",
		).join("\n");
		expect(
			splitReplyBlocks(text, names).filter((s) => s.kind === "block"),
		).toHaveLength(MAX_BLOCKS_PER_REPLY);
	});
});

describe("parseDirectiveAttributes", () => {
	it("reads quoted values only, few and short", () => {
		expect(parseDirectiveAttributes('{title="A" bad=x Size="2"}')).toEqual({
			title: "A",
			size: "2",
		});
		expect(
			parseDirectiveAttributes(
				`{${Array.from({ length: 12 }, (_, i) => `k${i}="${"v".repeat(300)}"`).join(" ")}}`,
			),
		).toSatisfy(
			(found: Record<string, string>) =>
				Object.keys(found).length === 10 &&
				Object.values(found).every((value) => value.length === 200),
		);
	});
});

const chartMod = {
	folder: "charts",
	files: {
		"mod.json": JSON.stringify({
			id: "charts",
			name: "Charts",
			version: "1.0.0",
			api: 2,
			slots: [
				{
					type: "reply.block",
					id: "chart",
					title: "Chart",
					entry: "chart.html",
					fence: "chart",
					hint: "JSON with labels and series",
				},
			],
		}),
		"chart.html": "<div></div>",
	},
};

describe("the agent's line about renderers", () => {
	it("names each running renderer with its hint", () => {
		const renderers = replyRenderersOf({ styles: [], mods: [chartMod] });
		expect(renderers).toEqual([
			{ via: "fence", name: "chart", hint: "JSON with labels and series" },
		]);
		expect(replyRenderersInstructions(renderers)).toMatch(
			/^Live blocks: .*```chart \(JSON with labels and series\)\.$/,
		);
	});

	it("says nothing without renderers, or when the mod is turned off", () => {
		expect(replyRenderersInstructions([])).toBeNull();
		expect(
			replyRenderersOf({ styles: [], mods: [chartMod], off: ["charts"] }),
		).toEqual([]);
	});
});

describe("a reply block's frame", () => {
	it("is given the block before the mod's code, and its text cannot end the script", () => {
		const html = modPageDocument(
			"<p>x</p>",
			{},
			{
				via: "fence",
				name: "chart",
				text: "</script><script>alert(1)</script>",
				attributes: {},
				key: "m1:0",
			},
		);
		const boot = html.indexOf("window.__ytimesyBlock=");
		expect(boot).toBeGreaterThan(html.indexOf("Content-Security-Policy"));
		expect(boot).toBeLessThan(html.indexOf("window.ytimesy = "));
		expect(html).not.toContain("</script><script>alert(1)");
		expect(html).toContain("\\u003c/script>");
	});
});

describe("the frame's error report", () => {
	it("does not count the browser's ResizeObserver loop notice as the mod's crash", () => {
		const html = modPageDocument("<p>x</p>", {});
		expect(html).toContain("ResizeObserver loop");
	});
});
