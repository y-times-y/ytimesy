import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModPart } from "./mod-parts";

describe("a part a mod may draw", () => {
	it("with customization off (or no mod for it) is exactly the built-in part", () => {
		const html = renderToStaticMarkup(
			<ModPart partKey="thread-list" input={() => ({})}>
				<ul className="sidebar-threads">
					<li>One</li>
				</ul>
			</ModPart>,
		);
		expect(html).toBe('<ul class="sidebar-threads"><li>One</li></ul>');
	});

	it("never computes a mod's input when no mod draws the part", () => {
		let asked = false;
		renderToStaticMarkup(
			<ModPart
				partKey="diff"
				input={() => {
					asked = true;
					return {};
				}}
			>
				<p>diff</p>
			</ModPart>,
		);
		expect(asked).toBe(false);
	});
});
