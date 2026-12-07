import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	SIDEBAR_SEARCH_DEBOUNCE_MS,
	SidebarSearchField,
	searchKeyAction,
} from "./sidebar-search-field";

function render(status = "") {
	return renderToStaticMarkup(
		<SidebarSearchField
			inputRef={createRef<HTMLInputElement>()}
			onQuery={() => undefined}
			onMove={() => undefined}
			onOpenActive={() => undefined}
			onClose={() => undefined}
			resultsId="results"
			status={status}
		/>,
	);
}

describe("SidebarSearchField", () => {
	it("is a labelled search landmark with a plain text input and a short placeholder", () => {
		const html = render();
		expect(html).toContain('role="search"');
		expect(html).toContain('aria-label="Search chats"');
		expect(html).toContain('placeholder="Search chats"');
		expect(html).toContain('type="text"');
		expect(html).toContain('aria-controls="results"');
		expect(html).not.toMatch(/<select|type="search"/);
	});
	it("starts empty with no clear button and no active result", () => {
		const html = render();
		expect(html).not.toContain("Clear search");
		expect(html).not.toContain("aria-activedescendant");
	});
	it("announces its status politely", () => {
		const html = render("3 chats");
		expect(html).toMatch(
			/<span class="sr-only" role="status" aria-live="polite">3 chats<\/span>/,
		);
	});
	it("settles typing within a tenth of a second", () => {
		expect(SIDEBAR_SEARCH_DEBOUNCE_MS).toBe(100);
	});
});

describe("searchKeyAction", () => {
	it("moves with the arrows and opens with Enter", () => {
		expect(searchKeyAction("ArrowDown", "x")).toBe("down");
		expect(searchKeyAction("ArrowUp", "x")).toBe("up");
		expect(searchKeyAction("Enter", "x")).toBe("open");
	});
	it("Escape empties the field first, then closes it", () => {
		expect(searchKeyAction("Escape", "login")).toBe("clear");
		expect(searchKeyAction("Escape", "")).toBe("close");
	});
	it("leaves typing, and an input method's composition, alone", () => {
		expect(searchKeyAction("a", "x")).toBeNull();
		expect(searchKeyAction("Enter", "x", true)).toBeNull();
		expect(searchKeyAction("Escape", "x", true)).toBeNull();
	});
});
