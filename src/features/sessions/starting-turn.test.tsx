import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { StartingTurn } from "./starting-turn";

it("shows the same calm line whatever the age of the turn", () => {
	for (const startedAt of [undefined, Date.now(), Date.now() - 500_000]) {
		const html = renderToStaticMarkup(<StartingTurn startedAt={startedAt} />);
		expect(html).toContain("Reading your message…");
		expect(html).not.toContain("<script");
	}
});

it("says the workspace is being prepared only when the server said so", () => {
	const html = renderToStaticMarkup(<StartingTurn phase="workspace" />);
	expect(html).toContain("Preparing your workspace…");
	expect(html).toContain('role="status"');
	expect(html).not.toContain("Reading your message");
});
