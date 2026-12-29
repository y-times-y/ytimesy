import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ContextUsage } from "./context-usage";

vi.mock("#/components/ui/popover", () => ({
	Popover: ({ children }: { children: ReactNode }) => children,
	PopoverTrigger: ({ children }: { children: ReactNode }) => (
		<button type="button">{children}</button>
	),
	PopoverContent: ({ children }: { children: ReactNode }) => (
		<div>{children}</div>
	),
}));

describe("context usage", () => {
	it("shows the reported token total, capacity and percentage", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 239000 }, modelContextWindow: 258000 }}
			/>,
		);
		expect(html).toContain("Context 93% full");
		expect(html).toContain("239K of 258K tokens");
	});
	it("draws what fills the context, and where the agent will compact", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{
					last: { totalTokens: 117000 },
					modelContextWindow: 300000,
					compactAtTokens: 240000,
					parts: { instructions: 18000, messages: 34000, work: 65000 },
				}}
				onCompact={() => {}}
			/>,
		);
		expect(html).toContain("Instructions and tools");
		expect(html).toContain("about 34K");
		expect(html).toContain("Commands and files");
		expect(html).toContain("183K");
		expect(html).toMatch(/context-usage-mark" style="left:80%"/);
		// Its label ends inside the card, however near the end the line is.
		expect(html).toContain("left:80%;transform:translateX(-80%)");
		expect(html).toContain("Compact now");
		expect(html).toContain('data-near="false"');
	});
	it("shows the total alone for a split that cannot be true", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{
					last: { totalTokens: 349_200 },
					modelContextWindow: 400_000,
					parts: { instructions: 0, messages: 0, work: 349_200 },
				}}
			/>,
		);
		expect(html).toContain("349.2K of 400K tokens");
		expect(html).not.toContain("Commands and files");
		expect(html).not.toContain("about 0");
	});
	it("says when the agent is about to compact", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{
					last: { totalTokens: 228000 },
					modelContextWindow: 300000,
					compactAtTokens: 240000,
				}}
				onCompact={() => {}}
			/>,
		);
		expect(html).toContain('data-near="true"');
		expect(html).toContain("Compacts itself soon");
		// No breakdown was reported: the total alone, nothing made up.
		expect(html).not.toContain("about");
	});
	it("draws no line for a model that was not the one measured", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{
					last: { totalTokens: 100000 },
					modelContextWindow: 300000,
					compactAtTokens: 240000,
				}}
				selectedCapacity={1000000}
				modelChanged
			/>,
		);
		expect(html).not.toContain("context-usage-mark");
	});
	it("recalculates usage against the selected model capacity", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				selectedCapacity={300000}
				modelChanged
			/>,
		);
		expect(html).toContain("Context about 40% full");
		expect(html).toContain("120K of 300K tokens");
		expect(html).not.toContain("1M tokens");
	});
	it("does not reuse the previous model capacity for an unknown model", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				modelChanged
			/>,
		);
		expect(html).toContain("Context capacity is unavailable");
		expect(html).not.toContain(" tokens");
	});
	it("shows a muted dashed ring saying no usage is reported yet, not nothing", () => {
		const html = renderToStaticMarkup(<ContextUsage />);
		expect(html).toContain("No usage reported yet");
		expect(html).toContain('stroke-dasharray="3 3"');
		expect(html).not.toContain(" tokens");
	});
	it("sizes a reading without a reported window against the picked model", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 50000 }, modelContextWindow: null }}
				selectedCapacity={200000}
			/>,
		);
		expect(html).toContain("25% full");
		expect(html).toContain("50K of 200K tokens");
	});
	it("shows compaction without inventing usage", () => {
		const html = renderToStaticMarkup(<ContextUsage compacting />);
		expect(html).toContain("Compacting context…");
		expect(html).not.toContain(" tokens");
	});
});
