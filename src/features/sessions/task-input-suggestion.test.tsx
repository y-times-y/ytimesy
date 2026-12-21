import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { suggestionBoot } from "./next-suggestion-client";
import { TaskInput } from "./task-input";

const box = (suggestion: string | null) =>
	renderToStaticMarkup(
		<TaskInput
			value=""
			onChange={() => {}}
			onSubmit={() => {}}
			suggestion={suggestion}
		/>,
	);

describe("the composer's suggested next message", () => {
	it("shows the text with a way to take it", () => {
		const html = box("Run the tests");
		expect(html).toContain("Run the tests");
		expect(html).toContain('aria-label="Use suggestion"');
		expect(html).toContain("data-suggested");
		expect(html).toContain("<textarea");
	});

	it("leaves the box as it was without one", () => {
		const html = box(null);
		expect(html).not.toContain("composer-suggestion");
		expect(html).not.toContain("data-suggested");
	});

	it("asks for suggestions from the first paint unless turned off", () => {
		const page = { documentElement: { dataset: {} as Record<string, string> } };
		let written = "";
		const run = (cookie: string) => {
			page.documentElement.dataset = {};
			written = "";
			Object.defineProperty(globalThis, "document", {
				configurable: true,
				value: {
					...page,
					get cookie() {
						return cookie;
					},
					set cookie(value: string) {
						written = value;
					},
				},
			});
			suggestionBoot("ytimesy-suggest");
			Reflect.deleteProperty(globalThis, "document");
		};
		run("");
		expect(written).toMatch(/^ytimesy-suggest=1;/);
		expect(page.documentElement.dataset.suggestions).toBeUndefined();
		run("a=1; ytimesy-suggest=0");
		expect(written).toBe("");
		expect(page.documentElement.dataset.suggestions).toBe("off");
	});
});
