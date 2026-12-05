import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { applyPlanUpdate } from "#/domain/agent-todos";
import { WorkspaceOverview } from "./workspace-overview";

it("shows workspace entry points without inventing progress or machine specs", () => {
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			tasks: [],
			items: [],
			changes: [],
			pullRequests: [],
			repository: "owner/project",
			desktop: { status: "stopped" },
			onOpen: () => {},
		}),
	);
	for (const title of [
		"Diff",
		"Files",
		"Desktop",
		"Terminal",
		"owner/project",
		"Not running",
	])
		expect(html).toContain(title);
	expect(html.match(/<button/g)).toHaveLength(4);
	expect(html).not.toContain("vCPU");
	expect(html).not.toContain("completed");
	expect(html).not.toContain("New task");
});

it("a chat on a computer has a Terminal card for the desktop app only, and no cloud Desktop card", () => {
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			onComputer: true,
			tasks: [],
			items: [],
			changes: [],
			pullRequests: [],
			desktop: { status: "stopped" },
			onOpen: () => {},
		}),
	);
	expect(html).toContain("Terminal");
	expect(html).toContain("overview-card inspector-tab-desktop-only");
	expect(html).not.toContain("Desktop");
	expect(html).not.toContain("Diffs");
});

it("shows the builder's latest plan update as the Todos checklist", () => {
	const first = applyPlanUpdate([], "turn", {
		plan: [
			{ step: "Read the schema", status: "in_progress" },
			{ step: "Write the migration", status: "pending" },
		],
	});
	const items = applyPlanUpdate(first, "turn", {
		plan: [
			{ step: "Read the schema", status: "completed" },
			{ step: "Write the migration", status: "in_progress" },
		],
	});
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			tasks: [],
			items,
			changes: [],
			pullRequests: [],
			desktop: { status: "stopped" },
			onOpen: () => {},
		}),
	);
	expect(html.match(/aria-label="Todos"/g)).toHaveLength(1);
	expect(html).toContain("1/2");
	expect(html).toContain("<s>Read the schema</s>");
	expect(html).toContain('data-status="in_progress"');
	expect(html).not.toContain("<h2>Plan</h2>");
});

const SESSION = "abcdef12-0000-4000-8000-000000000000";
const onComputerProps = {
	tasks: [],
	items: [],
	changes: [],
	pullRequests: [],
	desktop: { status: "stopped" as const },
	onOpen: () => {},
	onComputer: true,
};

it("a chat on a computer shows where it runs, and no cloud views", () => {
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			place: {
				sessionId: SESSION,
				computerName: "Het's MacBook",
				folder:
					"/Users/het/Documents/projects/a-very-long-folder-name/ytimesy-app",
				reveal: { platform: "darwin", run: () => {} },
			},
		}),
	);
	expect(html).toContain("Het&#x27;s MacBook");
	expect(html).toContain("ytimesy/local-abcdef12");
	expect(html).toContain('aria-label="Copy branch"');
	expect(html).toContain('aria-label="Show in Finder"');
	expect(html).toContain("…");
	// The Terminal card is the desktop app's (hidden by CSS elsewhere): see the next test.
	expect(html).toContain("inspector-tab-desktop-only");
	expect(html).not.toContain("Desktop");
	expect(html).toContain("<strong>Files</strong>");
	expect(html).toContain("0 files changed");
});

it("offers no file manager button away from the computer, and names the platform's own", () => {
	const away = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			place: { sessionId: SESSION, computerName: null, folder: null },
		}),
	);
	expect(away).toContain("Your computer");
	expect(away).toContain('aria-label="Copy branch"');
	expect(away).not.toContain("Show in");
	const windows = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			place: {
				sessionId: SESSION,
				computerName: "PC",
				folder: "C:\\work\\app",
				reveal: { platform: "win32", run: () => {} },
			},
		}),
	);
	expect(windows).toContain('aria-label="Show in Explorer"');
});

it("a chat in the cloud has no where-it-runs card", () => {
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			onComputer: false,
			place: { sessionId: SESSION, computerName: "x", folder: null },
		}),
	);
	expect(html).not.toContain("where-it-runs");
});

it("a computer chat's Files card names the computer's folder, full path in the tooltip, never the cloud repository", () => {
	const html = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			repository: "y-times-y/ytimesy",
			place: {
				sessionId: SESSION,
				computerName: "Het.local",
				folder: "/private/tmp/run/fx/plain",
			},
		}),
	);
	expect(html).not.toContain("y-times-y/ytimesy");
	expect(html).toContain("<small>plain</small>");
	expect(html).toContain('title="/private/tmp/run/fx/plain"');
});

it("a computer chat whose folder is not known yet falls back to the plain label, a cloud chat keeps its repository", () => {
	const unknown = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			repository: "y-times-y/ytimesy",
			place: { sessionId: SESSION, computerName: null, folder: null },
		}),
	);
	expect(unknown).not.toContain("y-times-y/ytimesy");
	expect(unknown).toContain("Workspace files");
	const cloud = renderToStaticMarkup(
		createElement(WorkspaceOverview, {
			...onComputerProps,
			onComputer: false,
			repository: "y-times-y/ytimesy",
		}),
	);
	expect(cloud).toContain("y-times-y/ytimesy");
});
