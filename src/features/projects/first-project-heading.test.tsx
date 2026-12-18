import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FirstProjectHeading } from "./first-project-heading";

it("says one short line per app and renders no action on the server", () => {
	const html = renderToStaticMarkup(<FirstProjectHeading />);
	// The web's line is unchanged; the desktop's is shown by CSS on html[data-desktop].
	expect(html).toContain(
		'<h2 class="first-project-web">Pick a repository to start</h2>',
	);
	expect(html).toContain("Open a folder or pick a repository");
	// The folder button loads only in the desktop app, after mount.
	expect(html).not.toContain("<button");
	expect(html).not.toContain("<a ");
	expect(html.match(/<p[\s>]/g)).toBeNull();
});
