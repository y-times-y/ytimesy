import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { YSquaredEmptyState } from "./y-squared-empty-state";

it("says what the Super agent is for, and suggests no messages", () => {
	const html = renderToStaticMarkup(<YSquaredEmptyState />);
	expect(html).toContain(
		"Super agent keeps track of this project&#x27;s threads.",
	);
	expect(html).not.toContain("Y²");
	expect(html).not.toContain("<button");
});

it("shows the Y mark above the stored welcome", () => {
	const html = renderToStaticMarkup(
		<YSquaredEmptyState welcome="I'm this project's Super agent." />,
	);
	expect(html).toContain("y2-mark");
	expect(html).toContain("I&#x27;m this project&#x27;s Super agent.");
	expect(html).not.toContain("keeps track of this project");
});
