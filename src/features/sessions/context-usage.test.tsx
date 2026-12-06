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
		expect(html).toContain("Context window:");
		expect(html).toContain("93% full");
		expect(html).toContain("239K of 258K tokens");
	});
	it("recalculates usage against the selected model capacity", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				selectedCapacity={300000}
				modelChanged
			/>,
		);
		expect(html).toContain("About 40% full");
		expect(html).toContain("120K of 300K tokens");
		expect(html).not.toContain("of 1M tokens");
	});
	it("does not reuse the previous model capacity for an unknown model", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				modelChanged
			/>,
		);
		expect(html).toContain("Context capacity is unavailable");
		expect(html).not.toContain("tokens");
	});
	it("shows the dashed ring only for a chat with nothing sent yet", () => {
		expect(renderToStaticMarkup(<ContextUsage />)).toBe("");
		const html = renderToStaticMarkup(<ContextUsage empty />);
		expect(html).toContain("Nothing sent yet");
		expect(html).not.toContain("No usage reported yet");
		expect(html).toContain('stroke-dasharray="3 3"');
		expect(html).not.toContain("tokens");
	});
	it("says an estimate is about N of M (estimated)", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				estimated
				context={{ last: { totalTokens: 50000 }, modelContextWindow: 200000 }}
			/>,
		);
		expect(html).toContain("about 50K tokens of 200K (estimated)");
		expect(html).toContain("About 25% full");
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
		expect(html).not.toContain("tokens");
	});
});
