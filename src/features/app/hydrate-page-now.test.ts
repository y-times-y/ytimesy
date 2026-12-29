import type { Root } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { hydratePageNow } from "./hydrate-page-now";

const element = (name: string) => ({ name }) as unknown as Element;
const page = (main: Element | null, first: Element | null) =>
	({
		querySelector: (selector: string) => (selector === "main" ? main : null),
		body: { firstElementChild: first },
	}) as unknown as Document;
const rootWith = (schedule?: (target: Element) => void) =>
	({ unstable_scheduleHydration: schedule }) as unknown as Root;

describe("hydrating the page at the ordinary priority", () => {
	it("asks React for the page's own content", () => {
		const schedule = vi.fn();
		const main = element("main");
		hydratePageNow(rootWith(schedule), page(main, element("body")));
		expect(schedule).toHaveBeenCalledWith(main);
	});

	it("falls back to the first element of a page without one", () => {
		const schedule = vi.fn();
		const first = element("first");
		hydratePageNow(rootWith(schedule), page(null, first));
		expect(schedule).toHaveBeenCalledWith(first);
	});

	it("changes nothing where React has no such call", () => {
		expect(() =>
			hydratePageNow(rootWith(), page(element("main"), null)),
		).not.toThrow();
	});
});
