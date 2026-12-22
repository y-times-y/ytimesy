import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomizeReview } from "#/domain/mods-self-check";
import { CustomizeReviewView } from "./customize-review";

const review = (over: Partial<CustomizeReview>): CustomizeReview => ({
	turnId: "t1",
	outcome: "kept",
	before: null,
	after: null,
	problems: [],
	...over,
});
const html = (over: Partial<CustomizeReview>) =>
	renderToStaticMarkup(
		<CustomizeReviewView
			review={review(over)}
			undoing={false}
			onUndo={() => {}}
			onClose={() => {}}
		/>,
	);

describe("the card after a change to the app", () => {
	it("shows before and after for a change that can be seen", () => {
		const card = html({ before: "AA", after: "BB" });
		expect(card.match(/<img/g)).toHaveLength(2);
	});

	it("names a plugin and shows no pictures, with Undo and Keep", () => {
		const card = html({ plugins: [{ name: "Weather", change: "added" }] });
		expect(card).not.toContain("<img");
		expect(card).not.toContain("mods-review-shots");
		expect(card).toContain("Weather");
		expect(card).toContain("Plugin added");
		expect(card).toContain('data-mods="review-undo"');
		expect(card).toContain('data-mods="review-keep"');
	});
});
