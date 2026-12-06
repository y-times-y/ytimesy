import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AddFolderToContinue } from "./add-folder-to-continue";

it("shows one inline button, with the folder as its tooltip and no paragraph", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<AddFolderToContinue folder="/Users/a/code/app" />
		</QueryClientProvider>,
	);
	expect(html).toContain("Add folder to continue");
	expect(html).toContain('title="/Users/a/code/app"');
	expect(html).not.toContain("<p>");
	expect(html).not.toContain('role="alert"');
});
