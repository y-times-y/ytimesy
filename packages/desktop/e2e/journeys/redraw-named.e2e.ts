import { expect, inject, test } from "vitest";
import { WebPage } from "../web";

const context = inject("e2e");

// React error #418 (the first draw differs from the server's page, so the page
// is drawn again) names no element, and it is too rare to catch by hand. When
// one happens in any journey, its failure must say where. Here an element is
// taken out of the server's page before the app starts, to cause one.
test("a page React has to draw again says which components were around the difference", async () => {
	const web = await WebPage.open(context);
	try {
		await web.page.addInitScript(() => {
			document.addEventListener("readystatechange", () => {
				if (document.readyState === "interactive")
					document.querySelector("textarea")?.remove();
			});
		});
		await web.page.reload({ waitUntil: "domcontentloaded" });
		await expect
			.poll(() => web.pageErrors.join("\n"), { timeout: 30_000 })
			.toMatch(/#418/);
		const named = web.pageErrors.find((line) => line.startsWith("[redraw]"));
		console.log(`[e2e] ${named?.slice(0, 700)}`);
		expect(named).toMatch(/at textarea[\s\S]*at form|at textarea[\s\S]*at div/);
	} finally {
		await web.page.context().browser()?.close();
	}
});
