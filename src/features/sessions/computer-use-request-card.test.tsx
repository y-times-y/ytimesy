import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionItemId } from "#/domain/ids";
import { ComputerUseRequestCard } from "./computer-use-request-card";

const EMOJI = /\p{Extended_Pictographic}/u;
const item = {
	kind: "computerUseRequest" as const,
	id: SessionItemId("t:computer-use"),
	reason: "Reopen the panel in Premiere and screenshot it",
};

describe("ComputerUseRequestCard", () => {
	it("is one line, the reason and a Turn on computer use button laid out like the push card", () => {
		const html = renderToStaticMarkup(<ComputerUseRequestCard item={item} />);
		expect(html).toContain('class="plan-proposal"');
		expect(html).toContain("Turn on computer use?");
		expect(html).toContain("Reopen the panel in Premiere");
		expect(html).toContain(">Turn on computer use</button>");
		expect(html).toContain('class="plan-proposal-approve"');
		expect(html).toContain("Waiting for you");
		expect(EMOJI.test(html)).toBe(false);
	});
});
