import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { computerChoices } from "#/domain/local-capabilities";
import { WHERE_CLOUD, WhereItRuns } from "./where-it-runs";

const caps = {
	providers: ["openai" as const],
	folders: [{ name: "app", path: "/Users/a/app" }],
};
const choices = computerChoices(
	[
		{ id: "a", name: "Studio", online: true, capabilities: caps },
		{ id: "b", name: "Old PC", online: false, capabilities: caps },
	],
	"a",
);

it("shows Cloud by default with no paragraph or extra copy", () => {
	const html = renderToStaticMarkup(
		<WhereItRuns choices={choices} value={WHERE_CLOUD} onChange={() => {}} />,
	);
	expect(html).toContain("Cloud");
	expect(html).toContain('aria-label="Where it runs"');
	expect(html).not.toContain("<p>");
});

it("shows the picked computer's name in the trigger", () => {
	const html = renderToStaticMarkup(
		<WhereItRuns choices={choices} value="a" onChange={() => {}} />,
	);
	expect(html).toContain("Studio");
});

it("offers the set-up line as a button that opens settings", () => {
	const html = renderToStaticMarkup(
		<WhereItRuns
			choices={[]}
			value={WHERE_CLOUD}
			onChange={() => {}}
			hint="This computer: set up"
			onHint={() => {}}
		/>,
	);
	expect(html).toContain("This computer: set up</button>");
	// No picker when there is no computer to choose.
	expect(html).not.toContain("aria-haspopup");
});
