import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
	composerComputers,
	computerChoices,
} from "#/domain/local-capabilities";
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
	expect(html).toContain("This computer");
	expect(html).not.toContain("Studio");
});

it("labels this computer the same with and without the list", () => {
	const early = composerComputers([], {
		paired: true,
		deviceId: "a",
		runner: "running",
		providers: ["openai"],
		folders: [],
	});
	const late = composerComputers(
		[{ id: "a", name: "Het.local", online: true, capabilities: caps }],
		{
			paired: true,
			deviceId: "a",
			runner: "running",
			providers: ["openai"],
			folders: [],
		},
	);
	expect(early[0]?.name).toBe("This computer");
	expect(late[0]?.name).toBe("This computer");
	expect(late[0]?.hostname).toBe("Het.local");
	const render = (c: typeof early) =>
		renderToStaticMarkup(
			<WhereItRuns choices={c} value="a" onChange={() => {}} />,
		);
	expect(render(early)).toContain("This computer");
	expect(render(late)).toContain("This computer");
	expect(render(late)).not.toContain("My Mac");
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
