import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandLink } from "./brand-link";

describe("BrandLink", () => {
	it("renders the logo as the home link with its label", () => {
		const html = renderToStaticMarkup(<BrandLink>logo</BrandLink>);
		expect(html).toContain('href="/"');
		expect(html).toContain('aria-label="Y times Y home"');
		expect(html).toContain("logo");
	});
});
