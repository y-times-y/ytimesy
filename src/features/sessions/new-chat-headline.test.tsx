import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Project } from "#/domain/projects";
import { NewChatHeadline } from "./new-chat-headline";
import { ProjectContext } from "./project-context";
import { ProjectPicker } from "./project-picker";

const project = {
	id: "project",
	name: "acme/shop-app",
	fullName: "acme/shop-app",
	branch: "main",
	repositoryId: 7,
	installationId: 9,
} as Project;

const render = (node: ReactNode) =>
	renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			{node}
		</QueryClientProvider>,
	);
const text = (html: string) => html.replace(/<[^>]+>/g, "").trim();

it("asks about the chosen project by its short name, which is the picker", () => {
	const html = render(
		<NewChatHeadline named>
			<ProjectPicker
				headline
				projects={[project]}
				selectedProject={project}
				onSelectProject={() => {}}
			/>
		</NewChatHeadline>,
	);
	expect(text(html)).toBe("What should we build in shop-app");
	expect(html).toMatch(/<h2>.*aria-label="Project".*<\/h2>/s);
	// The owner is one hover away, and the picker is not drawn as the pill.
	expect(html).toContain('title="acme/shop-app"');
	expect(html).not.toContain("data-empty");
});

it("without a chosen project asks what to work on, with one button to choose", () => {
	const html = render(
		<NewChatHeadline named={false}>
			<ProjectPicker headline projects={[project]} onSelectProject={() => {}} />
		</NewChatHeadline>,
	);
	expect(html).toContain("<h2>What should we work on?</h2>");
	expect(html).toMatch(/aria-label="Project" data-empty="true"/);
	expect(html).toContain("<span>Choose project</span>");
});

it("leaves the project out of the line under the box", () => {
	const html = render(
		<ProjectContext
			pickerInHeadline
			projects={[project]}
			selectedProject={project}
			onSelectProject={() => {}}
			onBaseBranchChange={() => {}}
		/>,
	);
	expect(html).not.toContain('aria-label="Project"');
	expect(html).toContain('aria-label="Start from main"');
});
