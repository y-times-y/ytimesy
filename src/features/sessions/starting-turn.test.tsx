import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { StartingTurn } from "./starting-turn";

it("shows the same calm line whatever the age of the turn", () => {
	for (const startedAt of [undefined, Date.now(), Date.now() - 500_000]) {
		const html = renderToStaticMarkup(<StartingTurn startedAt={startedAt} />);
		expect(html).toContain("Starting…");
		expect(html).not.toContain("<script");
	}
});
