import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Project } from "#/domain/projects";
import { AddProjectPanel } from "../projects/add-project-panel";
import { ProjectPicker, ProjectRow } from "./project-picker";

// The popover renders inline so its rows can be checked without a browser.
vi.mock("#/components/ui/popover", () => ({
	Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	PopoverTrigger: ({
		children,
		...props
	}: {
		children: ReactNode;
		className?: string;
		"aria-label"?: string;
	}) => (
		<button type="button" {...props}>
			{children}
		</button>
	),
	PopoverContent: ({ children }: { children: ReactNode }) => (
		<div data-menu="">{children}</div>
	),
}));

const project = (id: string, name: string, fullName: string): Project => ({
	id,
	name,
	fullName,
	installationId: 1,
	repositoryId: Number(id.replace(/\D/g, "")) || 1,
	branch: "main",
});
const folder: Project = {
	...project("f1", "notes", "notes"),
	localFolderId: "f1",
};
const projects = [project("p1", "api", "acme/api"), folder];

function render(node: ReactNode, client = new QueryClient()) {
	return renderToStaticMarkup(
		<QueryClientProvider client={client}>{node}</QueryClientProvider>,
	);
}

it("is search, one list of projects, and New project: nothing else", () => {
	const html = render(
		<ProjectPicker
			projects={projects}
			selectedProject={projects[0]}
			onSelectProject={() => {}}
		/>,
	);
	expect(html).toContain('placeholder="Search projects"');
	expect(html).toContain('role="listbox"');
	expect(html).toContain("<strong>api</strong>");
	expect(html).toContain("<small>acme</small>");
	expect(html).toContain("<strong>notes</strong>");
	expect(html).toContain("New project");
	for (const gone of [
		"GitHub repositories",
		"Connect GitHub",
		"Multi-repo",
		"Open a folder",
		"New repo",
		"Add from GitHub",
	])
		expect(html).not.toContain(gone);
	// A repository row names its owner, a folder says it is on this computer, so
	// the two are never mistaken for each other. The one icon is the trigger's.
	expect(html.match(/<small>This computer<\/small>/g)?.length).toBe(1);
	expect(html).not.toContain("lucide-git-branch");
	expect(html.match(/lucide-folder/g)?.length).toBe(1);
});

it("marks the selected project and names the trigger after it", () => {
	const html = render(
		<ProjectPicker
			projects={projects}
			selectedProject={projects[0]}
			onSelectProject={() => {}}
		/>,
	);
	expect(html).toContain('aria-selected="true"');
	expect(html.match(/aria-selected="false"/g)).toHaveLength(1);
	expect(html).toContain("<span>api</span>");
});

it("says Choose project with projects and none selected, Add repository with none at all", () => {
	const some = render(
		<ProjectPicker projects={projects} onSelectProject={() => {}} />,
	);
	expect(some).toContain("<span>Choose project</span>");
	expect(some).not.toContain("data-empty");
	const none = render(
		<ProjectPicker projects={[]} onSelectProject={() => {}} />,
	);
	expect(none).toContain("<span>Add repository</span>");
	expect(none).toContain("data-empty");
});

it("a row is words: the name, then the owner or This computer, and a check on the chosen one", () => {
	const html = render(
		<ProjectRow name="api" owner="acme" selected={false} onChoose={() => {}} />,
	);
	expect(html).not.toContain("<svg");
	expect(
		render(<ProjectRow name="notes" local selected onChoose={() => {}} />),
	).toMatch(/<small>This computer<\/small>.*lucide-check/);
	expect(html).toContain("<strong>api</strong>");
	expect(html).toContain("<small>acme</small>");
	expect(html).toContain('role="option"');
});

it("adds a project inline: one action per row, no popup", () => {
	const html = render(
		<AddProjectPanel
			projects={projects}
			onAdded={() => {}}
			onBack={() => {}}
		/>,
	);
	expect(html).toContain("New project");
	expect(html).toContain('aria-label="Back to projects"');
	expect(html).toContain("add-project-panel-actions");
	// Words only, like the project list it opens from: Back and Refresh are the icons.
	expect(html.match(/<svg/g)).toHaveLength(2);
	// Until GitHub answers, neither Connect GitHub nor what needs it.
	expect(html).not.toContain("Connect GitHub");
	expect(html).not.toContain("New repo");
	expect(html).not.toContain("Multi-repo");
	expect(html).not.toContain('role="dialog"');
});

it("offers only Connect GitHub until the app is installed somewhere", () => {
	const answered = (installed: boolean) => {
		const client = new QueryClient();
		client.setQueryData(["github", "repositories"], {
			installationUrl:
				"https://github.com/apps/ytimesy-agent/installations/new",
			installed,
			repositories: [],
		});
		return render(<AddProjectPanel projects={[]} onAdded={() => {}} />, client);
	};
	const missing = answered(false);
	expect(missing).toContain("Connect GitHub");
	expect(missing).not.toContain("Search repositories");
	expect(missing).not.toContain("New repo");
	const ready = answered(true);
	expect(ready).not.toContain("Connect GitHub");
	expect(ready).toContain("Search repositories");
	expect(ready).toContain("New repo");
});

it("has no back button when there is no list to go back to", () => {
	const html = render(<AddProjectPanel projects={[]} onAdded={() => {}} />);
	expect(html).not.toContain("Back to projects");
});
