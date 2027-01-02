import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IssueDetail } from "#/domain/github-issues";
import type { PullRequestDetail } from "#/domain/pull-request-review";

vi.mock("@tanstack/react-start", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-start")>();
	return { ...actual, useServerFn: () => vi.fn() };
});
// Panels this test does not open pull in the whole server-function tree.
vi.mock("../canvas/canvas-inspector", () => ({ CanvasInspector: () => null }));
vi.mock("./desktop-inspector", () => ({ DesktopInspector: () => null }));
vi.mock("./terminal-inspector", () => ({ TerminalInspector: () => null }));
vi.mock("./files-inspector", () => ({ FilesInspector: () => null }));

const { WorkspaceInspector } = await import("./workspace-inspector");

const ada = { login: "ada", avatarUrl: null, bot: false };

const pull: PullRequestDetail = {
	number: 8,
	title: "Parser speedup",
	body: "Faster.",
	url: "https://github.com/acme/app/pull/8",
	state: "open",
	head: "parser",
	headSha: "a".repeat(40),
	base: "main",
	author: "ada",
	authorAvatarUrl: null,
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-02T00:00:00.000Z",
	mergeable: true,
	mergeableState: "clean",
	additions: 3,
	deletions: 1,
	changedFiles: 1,
	comments: 0,
	checks: [{ name: "check", state: "passed", url: null }],
	reviews: [],
	files: [],
	conversation: [],
	participants: [ada],
	viewer: "ada",
	labels: [],
	assignees: [],
	requestedReviewers: [],
};

const issue: IssueDetail = {
	number: 42,
	title: "Crash on save",
	url: "https://github.com/acme/app/issues/42",
	state: "open",
	stateReason: null,
	author: ada,
	labels: [{ name: "bug", color: "d73a4a" }],
	assignees: [],
	comments: 0,
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-02T00:00:00.000Z",
	body: "Saving a file crashes the app.",
	conversation: [],
	linkedPullRequests: [],
	viewer: "ada",
};

type Props = Partial<Parameters<typeof WorkspaceInspector>[0]>;

function render(props: Props) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
		},
	});
	client.setQueryData(["pull-request", 9, 8], pull);
	client.setQueryData(["pull-request", 9, 7], {
		...pull,
		number: 7,
		title: "Own work",
		url: "https://github.com/acme/app/pull/7",
	});
	client.setQueryData(["pull-requests", "open", 9], { pullRequests: [] });
	client.setQueryData(["issue", 9, 42], issue);
	return renderToStaticMarkup(
		<QueryClientProvider client={client}>
			<WorkspaceInspector
				collapsed={false}
				activeView="pr"
				onActiveViewChange={() => undefined}
				desktop={{ status: "stopped" }}
				desktopBusy={false}
				onStartDesktop={() => undefined}
				overview={null}
				// The chat's own pull request is #7.
				pullRequest={{ installationId: 1, repositoryId: 9, number: 7 }}
				{...props}
			/>
		</QueryClientProvider>,
	);
}

/** The panels are lazy chunks, slow to load on a busy machine: render again until the wanted text shows. */
async function rendered(props: Props, wanted: string) {
	let html = render(props);
	for (let tries = 0; tries < 200 && !html.includes(wanted); tries++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		html = render(props);
	}
	return html;
}

// The first render loads the whole inspector (and its highlighter) cold: on a
// CI machine running this file alone that takes longer than vitest's 5 s.
describe("a pull request or issue clicked in a chat shows in the side panel", {
	timeout: 30_000,
}, () => {
	it("another chat's pull request: its review, with Open its chat and Open on GitHub", async () => {
		const html = await rendered(
			{
				pullRequestReference: {
					kind: "pull-request",
					installationId: 1,
					repositoryId: 9,
					number: 8,
					url: "https://github.com/acme/app/pull/8",
					ownerChat: { id: "chat-b", title: "Parser work" },
					at: 1,
				},
			},
			"Parser speedup",
		);
		expect(html).toContain("Parser speedup");
		expect(html).toContain("#8");
		expect(html).toContain("1 check passed");
		expect(html).toContain("Open its chat");
		expect(html).toContain('href="https://github.com/acme/app/pull/8"');
		expect(html).toContain('aria-label="Open on GitHub"');
	});

	it("a pull request no chat owns: no Open its chat", async () => {
		const html = await rendered(
			{
				pullRequestReference: {
					kind: "pull-request",
					installationId: 1,
					repositoryId: 9,
					number: 8,
					url: "https://github.com/acme/app/pull/8",
					at: 1,
				},
			},
			"Parser speedup",
		);
		expect(html).toContain("Parser speedup");
		expect(html).not.toContain("Open its chat");
	});

	it("with no clicked pull request the panel shows the chat's own, as before", async () => {
		const html = await rendered({}, "Own work");
		expect(html).toContain("#7");
		expect(html).not.toContain("Parser speedup");
		expect(html).not.toContain("#8");
		expect(html).not.toContain("Open its chat");
	});

	it("an issue: its title, state, body and labels, with Open on GitHub", async () => {
		const html = await rendered(
			{
				activeView: "issues",
				issueReference: {
					kind: "issue",
					installationId: 1,
					repositoryId: 9,
					number: 42,
					url: "https://github.com/acme/app/issues/42",
					at: 1,
				},
			},
			"Crash on save",
		);
		expect(html).toContain("Crash on save");
		expect(html).toContain("#42");
		expect(html).toContain("Open");
		expect(html).toContain("Saving a file crashes the app.");
		expect(html).toContain(">bug<");
		expect(html).toContain('href="https://github.com/acme/app/issues/42"');
		expect(html).not.toContain("Open its chat");
	});
});
