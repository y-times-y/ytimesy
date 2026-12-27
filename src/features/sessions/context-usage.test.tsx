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
		expect(html).toContain("239K / 258K tokens used");
	});
	it("recalculates usage against the selected model capacity", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				selectedCapacity={300000}
				modelChanged
			/>,
		);
		expect(html).toContain("Approximately 40% full");
		expect(html).toContain("120K / 300K tokens used");
		expect(html).not.toContain("1M tokens used");
	});
	it("does not reuse the previous model capacity for an unknown model", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 120000 }, modelContextWindow: 1000000 }}
				modelChanged
			/>,
		);
		expect(html).toContain("Context capacity is unavailable");
		expect(html).not.toContain("tokens used");
	});
	it("shows a muted dashed ring saying no usage is reported yet, not nothing", () => {
		const html = renderToStaticMarkup(<ContextUsage />);
		expect(html).toContain("No usage reported yet");
		expect(html).toContain('stroke-dasharray="3 3"');
		expect(html).not.toContain("tokens used");
	});
	it("says the tokens used when nobody has said how large the window is", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 50000 }, modelContextWindow: null }}
			/>,
		);
		expect(html).toContain("50K tokens used");
		expect(html).not.toContain("No usage reported yet");
	});
	it("sizes a reading without a reported window against the picked model", () => {
		const html = renderToStaticMarkup(
			<ContextUsage
				context={{ last: { totalTokens: 50000 }, modelContextWindow: null }}
				selectedCapacity={200000}
			/>,
		);
		expect(html).toContain("25% full");
		expect(html).toContain("50K / 200K tokens used");
	});
	it("shows compaction without inventing usage", () => {
		const html = renderToStaticMarkup(<ContextUsage compacting />);
		expect(html).toContain("Compacting context…");
		expect(html).not.toContain("tokens used");
	});
});
