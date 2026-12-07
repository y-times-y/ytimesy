import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ImportedFolderChoice } from "./imported-folder-choice";

it("is one short line with two actions, and never says add a folder to continue", () => {
	const html = renderToStaticMarkup(
		<ImportedFolderChoice
			chatId="c1"
			message="This folder is gone."
			onChosen={() => undefined}
		/>,
	);
	expect(html).toContain("This folder is gone.");
	expect(html).toContain("Pick another folder");
	expect(html).toContain("Continue without files");
	expect(html).not.toContain("<p>");
	expect(html).not.toMatch(/add folder to continue|imported/i);
});
