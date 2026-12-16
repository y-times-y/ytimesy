import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CustomizeBox } from "./mods-settings";

it("the Customize box shows a chat's Open Customize request, waiting for the person to press Customize", () => {
	const html = renderToStaticMarkup(
		<CustomizeBox
			onCustomize={async () => undefined}
			prefill={{ text: "Make the sidebar compact", at: 1 }}
		/>,
	);
	expect(html).toMatch(/<textarea[^>]*>Make the sidebar compact<\/textarea>/);
	expect(html).toContain(">Customize<");
	expect(
		renderToStaticMarkup(<CustomizeBox onCustomize={async () => undefined} />),
	).toMatch(/<textarea[^>]*><\/textarea>/);
});
