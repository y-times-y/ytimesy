import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddForm } from "./super-agent-editor";

const projects = [
	{ id: "p1", name: "Shop" },
	{ id: "p2", name: "Docs" },
];

function html() {
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<AddForm projects={projects} onDone={() => undefined} />
		</QueryClientProvider>,
	);
}

describe("New Super agent form", () => {
	it("picks the project with the app's own menu, never a native select", () => {
		const markup = html();
		expect(markup).not.toContain("<select");
		expect(markup).toContain('data-slot="menu-select-trigger"');
		expect(markup).toContain('aria-label="Project"');
		expect(markup).toContain("Choose a project");
	});

	it("keeps Add off until a project and a name are set", () => {
		expect(html()).toMatch(/<button[^>]*disabled[^>]*>Add<\/button>/);
	});
});
