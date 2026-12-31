import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { folderGroupProject } from "#/domain/local-thread-list";
import type { Project } from "#/domain/projects";
import {
	CHAT_SEEN_SINCE_STORAGE_KEY,
	projectColor,
	type SidebarChat,
} from "#/domain/sidebar-chats";
import { RenderAsHydrated } from "../app/first-paint";
import type { ShownChatModel } from "../sessions/shown-chat-model";
import { ProjectSidebar } from "./project-sidebar";

/** What open composers show; static markup never subscribes to the store. */
const composers = new Map<string, ShownChatModel>();
vi.mock("../sessions/shown-chat-model", async (original) => ({
	...(await original<typeof import("../sessions/shown-chat-model")>()),
	useShownChatModels: () => composers,
}));

const project = (id: string, name: string): Project => ({
	id,
	name,
	repositoryId: 1,
	installationId: 1,
	fullName: `acme/${id}`,
	branch: "main",
});
const projectColorOf = projectColor;
const alpha = project("alpha", "Alpha");
const beta = project("beta", "Beta");
const projectChats = [
	{
		project: alpha,
		chats: [
			{ id: "a1", title: "Older chat", updatedAt: "2026-10-01T00:00:00Z" },
		],
	},
	{
		project: beta,
		chats: [
			{ id: "b1", title: "Newest chat", updatedAt: "2026-10-19T00:00:00Z" },
		],
	},
];

function render(
	hydrated = true,
	extra: Partial<ComponentProps<typeof ProjectSidebar>> = {},
) {
	(globalThis as { window?: unknown }).window = {
		localStorage: { getItem: () => null, setItem: () => undefined },
	};
	return renderToStaticMarkup(
		<RenderAsHydrated value={hydrated}>
			<ProjectSidebar
				projects={[alpha, beta]}
				projectsLoading={false}
				selectedProjectId="alpha"
				onSelectProject={() => undefined}
				expanded
				onToggle={() => undefined}
				onAddProject={() => undefined}
				chats={projectChats[0].chats}
				onNewChat={() => undefined}
				projectChats={projectChats}
				onOpenMemory={() => undefined}
				memoryActive
				{...extra}
			/>
		</RenderAsHydrated>,
	);
}

afterEach(() => {
	delete (globalThis as { window?: unknown }).window;
});

describe("left sidebar: an account with no project", () => {
	const none = { projects: [], projectChats: [], chats: [] };
	it("lists the chats brought in from this computer", () => {
		const html = render(true, {
			...none,
			localRows: [
				{
					project: folderGroupProject("/work/web-app"),
					chat: {
						id: "l1",
						title: "Fix the flaky login test",
						updatedAt: "2026-10-19T00:00:00Z",
						executionPlace: "device",
						localOnly: true,
					},
				},
			],
		});
		expect(html).toContain("Fix the flaky login test");
		expect(html).not.toContain("No projects yet.");
		expect(html).not.toContain("Super agent");
	});
	it("says there is nothing yet without any", () => {
		expect(render(true, none)).toContain("No projects yet.");
	});
});

describe("left sidebar: Issues and Pull requests", () => {
	const open = () => undefined;
	it("lists Issues and Pull requests above Memory", () => {
		const html = render(true, { onOpenWorkItems: open });
		const issues = html.indexOf(">Issues");
		const pulls = html.indexOf(">Pull requests");
		const memory = html.indexOf(">Memory</button>");
		expect(issues).toBeGreaterThan(-1);
		expect(issues).toBeLessThan(pulls);
		expect(pulls).toBeLessThan(memory);
	});
	it("shows no badge until something waits on the user", () => {
		const html = render(true, {
			onOpenWorkItems: open,
			waitingOnYou: { pullRequests: 0, issues: 0 },
		});
		expect(html).not.toContain("sidebar-nav-badge");
	});
	it("badges only what waits on the user, and marks the open page", () => {
		const html = render(true, {
			onOpenWorkItems: open,
			workItemsActive: "pull-requests",
			waitingOnYou: { pullRequests: 3, issues: 0 },
		});
		expect(html.match(/sidebar-nav-badge/g)).toHaveLength(1);
		expect(html).toContain('aria-label="3 waiting on you"');
		expect(html).toMatch(
			/aria-current="page"[^>]*>(?:<svg[^>]*>.*?<\/svg>)Pull requests/s,
		);
	});
	it("is absent where the page cannot open", () => {
		const html = render();
		expect(html).not.toContain("Pull requests");
		expect(html).not.toContain(">Issues");
	});
});

describe("left sidebar: what a style needs to group rows by project", () => {
	const projects = ["one", "two", "three"].map((id) => ({
		...project(id, `Project ${id}`),
		yEnabled: true,
		ySquaredId: `y-${id}`,
	}));
	const groups = projects.map((entry, index) => ({
		project: entry,
		chats: [0, 1].map((n) => ({
			id: `${entry.id}-${n}`,
			title: `Chat ${n} of ${entry.id}`,
			// Newest first mixes the projects.
			updatedAt: `2026-10-0${1 + n * 3 + index}T00:00:00Z`,
		})),
	}));
	const rows = (html: string) =>
		[...html.matchAll(/<li [^>]*data-slot="([\w-]+-row)"[^>]*>/g)].map(
			([tag, slot]) => ({
				slot,
				project: /data-project-id="([^"]*)"/.exec(tag)?.[1],
				order: /--project-order:\s*(\d+)/.exec(tag)?.[1],
			}),
		);
	const html = () =>
		render(true, {
			projects,
			projectChats: groups,
			selectedProjectId: "one",
			chats: groups[0]?.chats ?? [],
		});

	it("names the project on every thread row", () => {
		const threads = rows(html()).filter((row) => row.slot === "thread-row");
		// One of the six is behind the Settled fold.
		expect(threads).toHaveLength(5);
		expect(new Set(threads.map((row) => row.project))).toEqual(
			new Set(["one", "two", "three"]),
		);
	});
	it("gives a Super agent and its project's threads one number, another for each project", () => {
		const all = rows(html());
		const agents = all.filter((row) => row.slot === "super-agent-row");
		expect(agents.map((row) => [row.project, row.order])).toEqual([
			["one", "1"],
			["two", "2"],
			["three", "3"],
		]);
		for (const row of all)
			expect(row.order).toBe(
				agents.find((agent) => agent.project === row.project)?.order,
			);
	});
	it("numbers a project without a Super agent after those with one", () => {
		const found = rows(
			render(true, {
				projects: [beta, ...projects],
				projectChats: [...groups, projectChats[1]] as typeof projectChats,
				selectedProjectId: "beta",
				chats: projectChats[1]?.chats ?? [],
			}),
		);
		expect(found.find((row) => row.project === "beta")?.order).toBe("4");
	});
});

describe("left sidebar: Threads search", () => {
	it("renders closed: an icon button, no field, the list untouched", () => {
		for (const hydrated of [false, true]) {
			const html = render(hydrated);
			expect(html).toContain('aria-label="Search chats"');
			expect(html).toContain('aria-expanded="false"');
			expect(html).not.toContain("sidebar-search-input");
			expect(html).not.toContain("<search");
			expect(html).not.toContain("data-searching");
			expect(html).toContain("Newest chat");
		}
	});
	it("renders the same before and after hydration, so nothing shifts", () => {
		const strip = (html: string) =>
			html.replace(/<script[\s\S]*?<\/script>/g, "");
		const button = (html: string) =>
			// The title holds the shortcut, known only once hydrated (as every other button's).
			strip(html)
				.match(/<button[^>]*sidebar-search-toggle[^>]*>/)?.[0]
				?.replace(/ title="[^"]*"/, "");
		expect(button(render(false))).toBeDefined();
		expect(button(render(false))).toBe(button(render(true)));
	});
});

describe("left sidebar", () => {
	it("has a Memory entry in the sidebar", () => {
		const html = render();
		expect(html).toMatch(/class="sidebar-nav-item" aria-current="page"/);
		expect(html).toContain(">Memory</button>");
		expect(html.match(/class="sidebar-nav-item"/g)).toHaveLength(1);
		expect(html).not.toContain("Memory graph");
	});

	it("has a top-left toggle for the closed sidebar, one in its header for the open one, and no rail", () => {
		const html = render();
		expect(html).toContain("left-sidebar-toggle");
		// The open sidebar's toggle sits in its header, after the logo.
		const header = html.slice(html.indexOf('class="sidebar-brand-row"'));
		expect(header.indexOf("wordmark")).toBeLessThan(
			header.indexOf("sidebar-brand-toggle"),
		);
		expect(header.indexOf("sidebar-brand-toggle")).toBeLessThan(
			header.indexOf('class="sidebar-toolbar"'),
		);
		expect(html).not.toContain("sidebar-rail");
		expect(html.match(/class="wordmark"/g)).toHaveLength(1);
	});

	it("lists every project's threads in one Threads list, newest first, with no per-project sections", () => {
		const html = render();
		expect(html).not.toContain("sidebar-list-header");
		expect(html).not.toContain(">Chats<");
		expect(html).not.toContain("Sort chats");
		expect(html).not.toContain("sidebar-folder");
		expect(html).not.toContain("sidebar-projects");
		expect(html).not.toContain('data-section="project"');
		expect(html).not.toContain("sidebar-plain-section");
		expect(html.match(/data-section="threads"/g)).toHaveLength(1);
		expect(html.match(/<h3 class="sidebar-section-title"/g)).toHaveLength(1);
		// Beta's chat is newer than Alpha's: it comes first in the same list.
		expect(html.indexOf(">Newest chat<")).toBeLessThan(
			html.indexOf(">Older chat<"),
		);
		expect(
			html.match(/<ul class="sidebar-chats sidebar-threads"/g),
		).toHaveLength(1);
	});

	it("shows each thread as a flat row with the project's dot and name, a hover card", () => {
		const html = render();
		const row = (id: string) => {
			const start = html.indexOf(`data-chat-id="${id}"`);
			return html.slice(start, html.indexOf("</li>", start));
		};
		for (const [id, name, color] of [
			["b1", "Beta", projectColorOf("beta")],
			["a1", "Alpha", projectColorOf("alpha")],
		] as const) {
			expect(row(id)).toContain('class="thread-id" data-in="sidebar"');
			expect(row(id)).toContain("sidebar-chat-meta-project");
			expect(row(id)).toContain(`background:${color}`);
			expect(row(id)).toContain(`<span>${name}</span>`);
		}
		// ThreadHoverCard's trigger wraps the row.
		expect(html).toContain('data-state="closed"');
	});

	it("gives every thread row a Y in its own colour, and the super agent keeps its own mark", () => {
		const numbered = [
			{
				id: "c1",
				title: "First",
				updatedAt: "2026-10-19T00:00:00Z",
				threadNumber: 1,
			},
			{
				id: "c2",
				title: "Second",
				updatedAt: "2026-10-18T00:00:00Z",
				threadNumber: 2,
			},
		];
		const html = render(true, {
			projectChats: [{ project: beta, chats: numbered }],
		});
		const row = (id: string) => {
			const start = html.indexOf(`data-chat-id="${id}"`);
			return html.slice(start, html.indexOf("</li>", start));
		};
		// The agent colours, in order: thread 1 the first, thread 2 the second.
		expect(row("c1")).toContain("--thread-color:#83C1FF");
		expect(row("c2")).toContain("--thread-color:#9CD242");
		expect(row("c1")).toContain('class="thread-mark"');
		expect(row("c1")).toContain('class="sidebar-chat-lead"');
		// No second "2": that is the super agent's.
		expect(row("c1")).not.toContain("y2-mark");
	});

	it("draws one thread Y for every thread row, and none for the super agent's row", () => {
		const html = render();
		const threadRows = html.match(/data-variant="thread"/g)?.length ?? 0;
		expect(threadRows).toBeGreaterThan(0);
		expect(html.match(/class="thread-mark"/g)).toHaveLength(threadRows);
	});

	it("names a numbered thread once: the dot and ytimesy-12, not the project twice", () => {
		const numbered = [
			{
				id: "b1",
				title: "Newest chat",
				updatedAt: "2026-10-19T00:00:00Z",
				threadNumber: 12,
			},
		];
		const html = render(true, {
			projectChats: [{ project: beta, chats: numbered }],
		});
		const row = html.slice(html.indexOf('data-chat-id="b1"'));
		const meta = row.slice(0, row.indexOf("</li>"));
		expect(meta).toContain('class="thread-id" data-in="sidebar"');
		expect(meta).toContain("beta-12");
		expect(meta).not.toContain("<span>Beta</span>");
	});

	it("has one + on the Threads header, for the open project, and no project headers", () => {
		const html = render();
		expect(html.match(/class="sidebar-section-add"/g)).toHaveLength(1);
		expect(html).toContain('aria-label="New chat in Alpha"');
		expect(html).not.toContain('aria-label="New chat in Beta"');
		expect(html).not.toContain("sidebar-project-name");
		expect(html).not.toContain("sidebar-section-collapse");
	});

	it("offers a project filter in the Threads header with several projects, none with one", () => {
		const html = render();
		expect(html).toContain('aria-label="Show threads of"');
		expect(html).toContain('aria-haspopup="listbox"');
		expect(html).toContain(">All projects<");
		expect(html).not.toContain("<select");
		expect(html).not.toContain("<option");
		const one = render(true, { projects: [alpha] });
		expect(one).not.toContain("sidebar-thread-filter");
	});

	it("puts chats waiting on the user first, then running ones, then the rest", () => {
		const groups = [
			{
				project: alpha,
				chats: [
					{
						id: "a1",
						title: "Asks a question",
						updatedAt: "2026-10-01T00:00:00Z",
						waitingOn: "question" as const,
					},
					{
						id: "a2",
						title: "Busy chat",
						updatedAt: "2026-10-02T00:00:00Z",
						turnStatus: "running" as const,
					},
					...Array.from({ length: 10 }, (_, index) => ({
						id: `d${index}`,
						title: `Done chat ${index}`,
						updatedAt: `2026-10-0${3 + (index % 6)}T00:00:00Z`,
					})),
				],
			},
		];
		(globalThis as { window?: unknown }).window = {
			localStorage: { getItem: () => null, setItem: () => undefined },
		};
		const html = renderToStaticMarkup(
			<RenderAsHydrated value>
				<ProjectSidebar
					projects={[alpha]}
					projectsLoading={false}
					selectedProjectId="alpha"
					onSelectProject={() => undefined}
					expanded
					onToggle={() => undefined}
					onAddProject={() => undefined}
					chats={groups[0].chats}
					onNewChat={() => undefined}
					projectChats={groups}
				/>
			</RenderAsHydrated>,
		);
		const needs = html.indexOf(">Asks a question<");
		const working = html.indexOf(">Busy chat<");
		const done = html.indexOf(">Done chat");
		expect(needs).toBeGreaterThan(-1);
		expect(needs).toBeLessThan(working);
		expect(working).toBeLessThan(done);
		expect(html).toContain('data-activity="needs-you"');
		expect(html).toContain('data-activity="running"');
		// Five finished chats show; the other five fold into Settled.
		expect(html).toContain(
			'<span>Settled</span><span class="sidebar-status-count">5</span>',
		);
		expect(html.match(/data-group="done"/g)).toHaveLength(5);
	});

	it("shows one status per row on the right, in words for screen readers", () => {
		(globalThis as { window?: unknown }).window = {
			localStorage: {
				getItem: (key: string) =>
					key === CHAT_SEEN_SINCE_STORAGE_KEY ? "1" : null,
				setItem: () => undefined,
			},
		};
		const pr = (
			number: number,
			state: "open" | "draft" | "merged" | "closed",
			checks: "passed" | "failed" | null = null,
		) => ({
			number,
			url: `https://github.com/acme/alpha/pull/${number}`,
			state,
			checks,
			failedChecks: checks === "failed" ? 1 : 0,
		});
		const at = "2026-10-20T00:00:00Z";
		const chats: SidebarChat[] = [
			{
				id: "q",
				title: "Asks",
				updatedAt: at,
				turnStatus: "completed",
				waitingOn: "question",
			},
			{
				id: "w",
				title: "Busy",
				updatedAt: at,
				turnStatus: "running",
				pr: pr(1, "open"),
			},
			{
				id: "h",
				title: "Helper busy",
				updatedAt: at,
				turnStatus: "completed",
				workingSince: at,
			},
			{
				id: "f",
				title: "Broke",
				updatedAt: at,
				turnStatus: "failed",
				waitingOn: "failed",
			},
			{
				id: "p",
				title: "Passing",
				updatedAt: at,
				pr: pr(42, "open", "passed"),
			},
			{
				id: "x",
				title: "Failing",
				updatedAt: at,
				pr: pr(41, "open", "failed"),
			},
			{ id: "d", title: "Drafted", updatedAt: at, pr: pr(44, "draft") },
			{ id: "m", title: "Merged", updatedAt: at, pr: pr(39, "merged") },
			{ id: "c", title: "Closed", updatedAt: at, pr: pr(40, "closed") },
			{ id: "u", title: "Unread", updatedAt: at, turnStatus: "completed" },
			{ id: "o", title: "Old", updatedAt: at },
		];
		// A section shows five finished chats and folds the rest into Settled,
		// so the rows are rendered in two sections' worth.
		const markup = (list: SidebarChat[]) =>
			renderToStaticMarkup(
				<RenderAsHydrated value>
					<ProjectSidebar
						projects={[alpha]}
						projectsLoading={false}
						selectedProjectId="alpha"
						onSelectProject={() => undefined}
						expanded
						onToggle={() => undefined}
						onAddProject={() => undefined}
						chats={list}
						onNewChat={() => undefined}
					/>
				</RenderAsHydrated>,
			);
		const html = markup(chats.slice(0, 9)) + markup(chats.slice(9));
		const row = (title: string) => {
			const start = html.lastIndexOf("<li", html.indexOf(`>${title}<`));
			return html.slice(start, html.indexOf("</li>", start));
		};
		expect(row("Asks")).toContain('aria-label="Asking you a question"');
		// A thread row shows a waiting chat as a dot, not an icon.
		expect(row("Asks")).toContain("sidebar-chat-needs-you");
		// Working beats the PR: no PR icon, a still title, and the spinner in
		// the time's place (the tooltip carries the working time).
		expect(row("Busy")).toContain('data-status="working"');
		expect(row("Busy")).not.toContain("sidebar-chat-pr");
		expect(row("Busy")).not.toContain("sidebar-chat-age");
		expect(row("Busy")).toContain(
			'<span class="sidebar-chat-title" data-control="thread-title">Busy</span>',
		);
		expect(row("Busy")).toContain("sidebar-chat-working");
		expect(row("Busy")).toContain("t-matrix");
		expect(row("Busy")).not.toContain("sidebar-title-shimmer");
		expect(row("Helper busy")).toContain('data-status="working"');
		expect(row("Helper busy")).toContain("sidebar-chat-working");
		expect(row("Broke")).toContain('aria-label="Last turn failed"');
		expect(row("Broke")).toContain("lucide-triangle-alert");
		expect(row("Passing")).toContain(
			'aria-label="PR #42 open · checks passed"',
		);
		expect(row("Passing")).toContain('data-checks="passed"');
		expect(row("Passing")).toContain("#42");
		expect(row("Failing")).toContain(
			'aria-label="PR #41 open · 1 check failed"',
		);
		expect(row("Failing")).toContain('data-checks="failed"');
		expect(row("Drafted")).toContain('aria-label="Draft PR #44"');
		expect(row("Drafted")).toContain('data-pr="draft"');
		expect(row("Merged")).toContain('aria-label="PR #39 merged"');
		expect(row("Merged")).toContain('data-pr="merged"');
		expect(row("Closed")).toContain('aria-label="PR #40 closed"');
		expect(row("Closed")).toContain('data-pr="closed"');
		expect(row("Unread")).toContain('class="sidebar-chat-unread"');
		expect(row("Unread")).toContain('aria-label="New reply"');
		expect(row("Old")).toContain('data-status="idle"');
		expect(row("Old")).toContain("sidebar-chat-age");
	});

	it("renders the server's markup while hydrating, whatever this browser saved", () => {
		const html = render(false);
		expect(html).not.toContain("data-sort-view");
		// Rows carry the ids the first-paint stylesheet targets.
		expect(html).toMatch(/class="sidebar-chat-row"[^>]*data-chat-id="a1"/);
		// Every project's threads render, none hidden by a saved choice.
		expect(html).toContain("Newest chat");
		expect(html).toContain("Older chat");
	});

	it("renders every Done row while hydrating, past the fold hidden, and marks what the rows script needs", () => {
		const done = Array.from({ length: 10 }, (_, index) => ({
			id: `d${index}`,
			title: `Done chat ${index}`,
			turnStatus: "completed" as const,
			updatedAt: `2026-10-${String(10 + index).padStart(2, "0")}T00:00:00Z`,
		}));
		const markup = (hydrated: boolean) => {
			(globalThis as { window?: unknown }).window = {
				localStorage: { getItem: () => null, setItem: () => undefined },
			};
			return renderToStaticMarkup(
				<QueryClientProvider client={new QueryClient()}>
					<RenderAsHydrated value={hydrated}>
						<ProjectSidebar
							projects={[alpha]}
							projectsLoading={false}
							selectedProjectId="alpha"
							onSelectProject={() => undefined}
							expanded
							onToggle={() => undefined}
							onAddProject={() => undefined}
							chats={done}
							onNewChat={() => undefined}
							projectChats={[{ project: alpha, chats: done }]}
							onOpenSettings={() => undefined}
							account={{ name: "Ada Lovelace" }}
						/>
					</RenderAsHydrated>
				</QueryClientProvider>,
			);
		};
		const section = (html: string) =>
			html.slice(
				html.indexOf('data-section="threads"'),
				html.indexOf("</section>", html.indexOf('data-section="threads"')),
			);
		const serverHtml = markup(false);
		// Every finished chat renders: five visible, five past the fold hidden.
		expect(section(serverHtml).match(/data-group="done"/g)).toHaveLength(10);
		expect(
			section(serverHtml).match(/data-done-overflow="true"/g),
		).toHaveLength(5);
		expect(serverHtml).toContain(
			'data-seen-key="d9:completed:2026-10-19T00:00:00Z" data-updated-at="2026-10-19T00:00:00Z" data-unread-mark="true"',
		);
		expect(serverHtml).toContain("<script>");
		// The account button renders from the page's user, not after its read.
		expect(serverHtml).toContain('class="sidebar-account-name">Ada Lovelace<');
		const hydratedHtml = markup(true);
		expect(hydratedHtml.match(/data-group="done"/g)).toHaveLength(5);
		expect(hydratedHtml).not.toContain("data-done-overflow");
		expect(hydratedHtml).not.toContain("data-seen-key");
		expect(hydratedHtml).not.toContain("<script>");
	});

	it("a project without Y has no Super agent row; its threads are in Threads", () => {
		const html = render();
		expect(html).not.toContain("sidebar-y2");
		expect(html).toContain('data-section="threads"');
		expect(html).not.toContain('data-section="project"');
	});
});

describe("Y projects: the Y² and Threads sections", () => {
	const at = "2026-10-20T00:00:00Z";
	const pr = {
		number: 105,
		url: "https://github.com/acme/alpha/pull/105",
		state: "open" as const,
		checks: "passed" as const,
		failedChecks: 0,
	};
	const finished = Array.from({ length: 10 }, (_, index) => ({
		id: `t${index}`,
		title: `Thread ${index}`,
		updatedAt: `2026-10-${String(10 + index).padStart(2, "0")}T00:00:00Z`,
		turnStatus: "completed" as const,
	}));
	const alphaChats: SidebarChat[] = [
		{ id: "y2", title: "Y²", role: "y2", updatedAt: at },
		{ id: "busy", title: "Busy", updatedAt: at, turnStatus: "running" },
		{ id: "asks", title: "Asks", updatedAt: at, waitingOn: "question" },
		{ id: "secret", title: "Needs a key", updatedAt: at, waitingOn: "secret" },
		{
			id: "shipped",
			title: "Shipped",
			updatedAt: at,
			turnStatus: "completed",
			pr,
			listedModelId: "gpt-5",
			workspaceId: "ws-1",
		},
		...finished,
	];
	const betaChats: SidebarChat[] = [
		{ id: "b1", title: "Plain chat", updatedAt: "2026-09-01T00:00:00Z" },
	];
	const view = (
		hydrated = true,
		extra: Partial<ComponentProps<typeof ProjectSidebar>> = {},
	) =>
		render(hydrated, {
			chats: alphaChats,
			projectChats: [
				{ project: alpha, chats: alphaChats },
				{ project: beta, chats: betaChats },
			],
			...extra,
		});
	const sections = (html: string) => {
		const y2 = html.indexOf('data-section="y2"');
		const threads = html.indexOf('data-section="threads"');
		return {
			y2: html.slice(y2, threads),
			threads: html.slice(threads, html.indexOf("</section>", threads)),
		};
	};
	describe("Y sections", () => {
		it("with two Y projects there is one Super agent row each and one Threads list holding both projects' threads", () => {
			const betaY: SidebarChat[] = [
				{ id: "y2-beta", title: "Y²", role: "y2", updatedAt: at },
				{ id: "beta-thread", title: "Beta thread", updatedAt: at },
			];
			const html = view(true, {
				projects: [
					{ ...alpha, yEnabled: true },
					{ ...beta, yEnabled: true },
				],
				projectChats: [
					{ project: alpha, chats: alphaChats },
					{ project: beta, chats: betaY },
				],
			});
			expect(html).not.toContain('data-section="project"');
			const { y2, threads } = sections(html);
			expect(y2.match(/data-role="y2"/g)).toHaveLength(2);
			expect(y2).toContain('data-chat-id="y2-beta"');
			expect(y2).toContain('data-chat-id="y2"');
			expect(threads).toContain('data-chat-id="busy"');
			expect(threads).toContain('data-chat-id="beta-thread"');
			// One list for both projects, split by state, not by project.
			expect(threads.match(/sidebar-thread-group-title/g)).toHaveLength(3);
		});
		it('labels the section "Super agent" once (the mark is already there), never a second label in the row', () => {
			const html = view();
			expect(html.match(/Super agent/g)).toHaveLength(1);
			expect(html).not.toContain("Y²");
			expect(html).toContain(
				'<h3 class="sidebar-section-title" id="sidebar-section-y2">Super agent</h3>',
			);
			expect(html).toContain('aria-labelledby="sidebar-section-y2"');
			expect(html).toContain('aria-labelledby="sidebar-section-threads"');
		});

		it("lists one row per Y project: the mark, the project's name, its age and a thread summary", () => {
			const { y2 } = sections(view());
			expect(y2.match(/data-role="y2"/g)).toHaveLength(1);
			expect(y2).toContain('class="y2-mark"');
			expect(y2).toContain('data-live="true"');
			expect(y2).toContain(
				'<span class="sidebar-chat-title" data-control="thread-title">Alpha</span>',
			);
			expect(y2).toContain("<span>1 working · 2 needs you</span>");
			// The cloud Super agent has the thread rows' cloud icon.
			expect(y2).toContain('data-meta="machine"');
			expect(y2).not.toContain('data-meta="computer"');
			// Threads that need the person show the needs-you dot in the age's
			// place: never the question-mark icon (that is for a chat asking).
			expect(y2).toContain('class="sidebar-chat-needs-you"');
			expect(y2).toContain('aria-label="2 threads need you"');
			expect(y2).not.toContain("lucide-message-circle-question");
			// Not the plain project, nor any thread.
			expect(y2).not.toContain("Beta");
			expect(y2).not.toContain("Asks");
		});

		it("a computer's Super agent is its own row: the laptop icon and the computer's name, counting that computer's threads", () => {
			const mac: SidebarChat = {
				id: "y2-mac",
				title: "Y²",
				role: "y2",
				updatedAt: at,
				deviceId: "d1",
				computerName: "Het's Mac",
				listedModelId: "local/openai/gpt-5",
			};
			const macChats: SidebarChat[] = [
				mac,
				...alphaChats,
				{
					id: "mac-run",
					title: "On the Mac",
					updatedAt: at,
					turnStatus: "running",
					deviceId: "d1",
				},
			];
			const html = view(true, {
				projects: [{ ...alpha, yEnabled: true }],
				chats: macChats,
				projectChats: [{ project: alpha, chats: macChats }],
			});
			const { y2 } = sections(html);
			expect(y2.match(/data-role="y2"/g)).toHaveLength(2);
			// The computer's row first, as the list gave it.
			expect(y2.indexOf('data-chat-id="y2-mac"')).toBeLessThan(
				y2.indexOf('data-chat-id="y2"'),
			);
			const macRow = y2.slice(
				y2.indexOf('data-chat-id="y2-mac"'),
				y2.indexOf('data-chat-id="y2"'),
			);
			expect(macRow).toContain("Het&#x27;s Mac");
			expect(macRow).toContain('data-meta="computer"');
			expect(macRow).not.toContain('data-meta="machine"');
			const cloudRow = y2.slice(y2.indexOf('data-chat-id="y2"'));
			expect(cloudRow).toContain('data-meta="machine"');
			expect(cloudRow).toContain("1 working · 2 needs you");
			expect(macRow).toContain("<span>Het&#x27;s Mac</span>");
		});

		it("several Super agents: each row shows its name and, under it, its role; the primary keeps the project's name", () => {
			const scout: SidebarChat = {
				id: "y2-scout",
				title: "Y²",
				role: "y2",
				updatedAt: at,
			};
			const chats: SidebarChat[] = [...alphaChats, scout];
			const project = {
				...alpha,
				yEnabled: true,
				superAgents: [
					{
						id: "y2",
						projectId: alpha.id,
						name: null,
						role: null,
						rank: 0,
						askFirst: false,
					},
					{
						id: "y2-scout",
						projectId: alpha.id,
						name: "Scout",
						role: "research",
						rank: 1,
						askFirst: false,
					},
				],
			};
			const html = view(true, {
				projects: [project],
				chats,
				projectChats: [{ project, chats }],
			});
			const { y2 } = sections(html);
			expect(y2.match(/data-role="y2"/g)).toHaveLength(2);
			const scoutRow = y2.slice(y2.indexOf('data-chat-id="y2-scout"'));
			expect(scoutRow).toContain('data-agent-name="Scout"');
			expect(scoutRow).toContain(
				'<span class="sidebar-chat-title" data-control="thread-title">Scout</span>',
			);
			expect(scoutRow).toContain("<span>research</span>");
			expect(scoutRow).toContain('aria-label="Settings of Scout"');
			const primaryRow = y2.slice(
				y2.indexOf('data-chat-id="y2"'),
				y2.indexOf('data-chat-id="y2-scout"'),
			);
			expect(primaryRow).toContain(
				'<span class="sidebar-chat-title" data-control="thread-title">Alpha</span>',
			);
			// The section offers another one for the project.
			expect(y2).toContain('aria-label="Add a Super agent"');
		});

		it("a Super agent row has an Archive action like a thread row's; a computer's first one has it when its app can archive it", () => {
			const archive = () => undefined;
			const html = view(true, {
				projects: [{ ...alpha, yEnabled: true }],
				onArchiveSuperAgent: archive,
			});
			const { y2 } = sections(html);
			expect(y2).toContain('aria-label="Archive Alpha"');
			expect(y2).toContain('title="Archive Super agent"');
			expect(y2).toContain('class="sidebar-chat-archive"');
			// Without the handler there is no button.
			expect(
				sections(view(true, { projects: [{ ...alpha, yEnabled: true }] })).y2,
			).not.toContain("Archive Alpha");
			const local = { ...alpha, id: "local-0123456789abcdef", yEnabled: true };
			const mine: SidebarChat[] = [
				{ id: "y2", title: "Y²", role: "y2", updatedAt: at },
			];
			const onComputer = view(true, {
				projects: [local],
				chats: mine,
				projectChats: [{ project: local, chats: mine }],
				onArchiveSuperAgent: archive,
			});
			expect(sections(onComputer).y2).not.toContain("Archive ");
			const newer = { ...local, archivesFirstSuperAgent: true };
			expect(
				sections(
					view(true, {
						projects: [newer],
						chats: mine,
						projectChats: [{ project: newer, chats: mine }],
						onArchiveSuperAgent: archive,
					}),
				).y2,
			).toContain('title="Archive Super agent"');
		});

		it("an archived Super agent leaves no row, and none waits for a new one", () => {
			const project = { ...alpha, yEnabled: true, ySquaredArchived: true };
			const rest: SidebarChat[] = [
				{ id: "t1", title: "A thread", updatedAt: at },
			];
			const html = view(true, {
				projects: [project],
				chats: rest,
				projectChats: [{ project, chats: rest }],
			});
			expect(html).not.toContain('data-role="y2"');
			expect(html).not.toContain("data-pending");
			expect(html).toContain('data-chat-id="t1"');
		});

		it("a Super agent the project no longer lists leaves its row at once, before the chat list is read again", () => {
			const scout: SidebarChat = {
				id: "y2-scout",
				title: "Y²",
				role: "y2",
				updatedAt: at,
			};
			const chats: SidebarChat[] = [...alphaChats, scout];
			const project = {
				...alpha,
				yEnabled: true,
				// Scout was just archived: the project's list no longer holds it.
				ySquaredIds: ["y2"],
				superAgents: [
					{
						id: "y2",
						projectId: alpha.id,
						name: null,
						role: null,
						rank: 0,
						askFirst: false,
					},
				],
			};
			const { y2 } = sections(
				view(true, {
					projects: [project],
					chats,
					projectChats: [{ project, chats }],
				}),
			);
			expect(y2).toContain('data-chat-id="y2"');
			expect(y2).not.toContain('data-chat-id="y2-scout"');
		});

		it("lists the Y threads flat: title, then a grey line with project, model, machine and PR", () => {
			const { threads } = sections(view());
			expect(threads).toContain('class="sidebar-chats sidebar-threads"');
			const row = threads.slice(threads.indexOf('data-chat-id="shipped"'));
			const shipped = row.slice(0, row.indexOf("</li>"));
			expect(shipped).toContain('data-variant="thread"');
			expect(shipped).toContain(
				'<span class="sidebar-chat-title" data-control="thread-title">Shipped</span>',
			);
			expect(shipped).toContain(
				'class="sidebar-chat-meta-project"><span class="sidebar-project-dot"',
			);
			expect(shipped).toContain("<span>Alpha</span>");
			expect(shipped).toContain('data-meta="model"');
			expect(shipped).toContain('title="GPT 5"');
			// The model's own mark, not a generic chip.
			expect(shipped).toContain('data-provider="openai"');
			expect(shipped).not.toContain("lucide-cpu");
			expect(shipped).toContain('data-meta="machine"');
			// The PR badge sits on the second line, outside the button.
			expect(shipped).toContain('class="sidebar-chat-meta-end"');
			expect(shipped).toContain("#105");
			expect(shipped.indexOf("sidebar-chat-meta-end")).toBeGreaterThan(
				shipped.indexOf("</button>"),
			);
			// The age stays top right.
			expect(shipped).toContain('class="sidebar-chat-age"');
			// A thread without a model or workspace shows neither icon.
			const plainRow = threads.slice(threads.indexOf('data-chat-id="busy"'));
			expect(plainRow.slice(0, plainRow.indexOf("</li>"))).not.toContain(
				"data-meta=",
			);
		});

		it("a chat with nothing sent shows the model and the place its composer has selected, not the server's default", () => {
			const unsent: SidebarChat = {
				id: "unsent",
				title: "New session",
				executionPlace: "cloud",
				workspaceId: "w1",
				listedModelId: "gpt-5",
				updatedAt: at,
			};
			const chats = [...alphaChats, unsent];
			const row = () => {
				const { threads } = sections(
					view(true, { chats, projectChats: [{ project: alpha, chats }] }),
				);
				const from = threads.slice(threads.indexOf('data-chat-id="unsent"'));
				return from.slice(0, from.indexOf("</li>"));
			};
			expect(row()).toContain('data-meta="machine"');
			composers.set("unsent", {
				modelId: "local/claude-code/claude-opus-5-5",
				unsent: true,
				place: "device",
			});
			expect(row()).toContain('data-meta="computer"');
			expect(row()).not.toContain('data-meta="machine"');
			expect(row()).toContain('data-provider="claude-code"');
			expect(row()).toContain('title="Claude Opus 5.5"');
			composers.clear();
		});

		it("orders Needs you, then Working, then Done, and folds the rest into Settled", () => {
			const { threads } = sections(view());
			const at = (title: string) => threads.indexOf(`>${title}</span>`);
			expect(at("Asks")).toBeGreaterThan(-1);
			expect(at("Needs a key")).toBeGreaterThan(at("Asks") - 1);
			expect(at("Busy")).toBeGreaterThan(at("Needs a key"));
			// Done by recency: the newest finished threads, five visible (one is the PR thread).
			expect(at("Shipped")).toBeGreaterThan(at("Busy"));
			expect(at("Thread 9")).toBeGreaterThan(at("Shipped"));
			expect(threads).toContain(">Thread 6<");
			expect(threads).not.toContain(">Thread 5<");
			expect(threads).toContain(
				'aria-expanded="false" aria-controls="sidebar-settled-list"',
			);
			expect(threads).toContain(
				'<span>Settled</span><span class="sidebar-status-count">7</span>',
			);
			expect(threads).not.toContain('id="sidebar-settled-list"');
			expect(threads).not.toContain("Show 7 more");
		});

		it("keeps the Y² and Threads sections flat: no nesting classes, guide line or in-row fold", () => {
			const html = view();
			for (const gone of [
				"sidebar-y2-branch",
				"sidebar-y2-threads",
				"sidebar-y2-label",
				"sidebar-y2-count",
				"sidebar-y2-toggle",
				'class="sidebar-y2"',
				"sidebar-section-label",
				"Collapse Y² threads",
			])
				expect(html).not.toContain(gone);
			expect(html).not.toContain("<h3>Y</h3>");
		});

		it("never draws the question-mark icon on the Super agent row, whatever its threads or it asks", () => {
			// Threads needing you, failed threads, a Super agent asking, a
			// Super agent waiting for setup, a pending row: none is the "?".
			const states: SidebarChat[][] = [
				alphaChats,
				[
					{ id: "y2", title: "Y²", role: "y2", updatedAt: at },
					{ id: "f", title: "Failed", updatedAt: at, waitingOn: "failed" },
				],
				[
					{
						id: "y2",
						title: "Y²",
						role: "y2",
						updatedAt: at,
						waitingOn: "question",
					},
				],
				[{ id: "y2", title: "Y²", role: "y2", waitsForSetup: true }],
				[{ id: "y2", title: "Y²", role: "y2" }],
			];
			for (const chats of states) {
				const { y2 } = sections(
					view(true, {
						projects: [alpha],
						chats,
						projectChats: [{ project: alpha, chats }],
					}),
				);
				expect(y2).toContain('data-role="y2"');
				expect(y2).toContain('class="y2-mark"');
				expect(y2).not.toContain("lucide-message-circle-question");
				expect(y2).not.toContain("lucide-circle-help");
			}
			const pending = render(true, {
				projects: [{ ...alpha, yEnabled: true }],
				chats: [],
				projectChats: [{ project: alpha, chats: [] }],
			});
			expect(pending).toContain('data-pending="true"');
			expect(pending).not.toContain("lucide-message-circle-question");
		});

		it("groups the one Threads list by state: Needs you, Working, Recently finished, then Settled", () => {
			const { threads } = sections(view());
			const title = (text: string) =>
				threads.indexOf(`<h4 class="sidebar-thread-group-title">${text}`);
			expect(title("Needs you")).toBeGreaterThan(-1);
			expect(title("Needs you")).toBeLessThan(title("Working"));
			expect(title("Working")).toBeLessThan(title("Recently finished"));
			expect(title("Recently finished")).toBeLessThan(
				threads.indexOf("sidebar-settled-toggle"),
			);
			expect(threads.indexOf(">Asks<")).toBeGreaterThan(title("Needs you"));
			expect(threads.indexOf(">Asks<")).toBeLessThan(title("Working"));
			expect(threads.indexOf(">Busy<")).toBeGreaterThan(title("Working"));
			expect(threads.indexOf(">Busy<")).toBeLessThan(
				title("Recently finished"),
			);
			expect(threads.indexOf(">Shipped<")).toBeGreaterThan(
				title("Recently finished"),
			);
			// A state nothing is in gets no heading.
			const calm = sections(
				view(true, {
					projects: [alpha],
					chats: finished,
					projectChats: [{ project: alpha, chats: finished }],
				}),
			).threads;
			expect(calm).not.toContain(">Needs you");
			expect(calm).not.toContain(">Working");
			expect(calm).toContain(">Recently finished");
		});

		it("has one + on the Threads header, for the open project, and none on the Super agent section", () => {
			const html = view();
			const { threads, y2 } = sections(html);
			expect(threads.match(/sidebar-section-add/g)).toHaveLength(1);
			expect(threads).toContain('aria-label="New chat in Alpha"');
			expect(y2).not.toContain("sidebar-section-add");
		});

		it("lists the other project's threads in the same list, newest first, tagged with their project", () => {
			const html = view(false); // before hydration Settled rows render too
			expect(html).not.toContain('data-section="project"');
			const { threads } = sections(html);
			expect(threads).toContain(">Plain chat<");
			expect(threads.indexOf("Thread 9")).toBeLessThan(
				threads.indexOf("Plain chat"),
			);
			const row = threads.slice(threads.indexOf('data-chat-id="b1"'));
			expect(row.slice(0, row.indexOf("</li>"))).toContain("<span>Beta</span>");
			expect(html).not.toContain(">Chats<");
		});
	});

	it("shows the Super agent and Threads sections once, before hydration too", () => {
		const server = view(false);
		expect(server.match(/data-section="y2"/g)).toHaveLength(1);
		expect(server.match(/data-section="threads"/g)).toHaveLength(1);
		expect(server).not.toContain('data-section="project"');
		expect(server.indexOf('data-section="y2"')).toBeLessThan(
			server.indexOf('data-section="threads"'),
		);
	});

	it("renders every Settled row hidden while hydrating, for the rows script, and none once hydrated", () => {
		const server = view(false);
		const { threads } = sections(server);
		expect(threads.match(/data-done-overflow="true"/g)).toHaveLength(7);
		expect(threads.match(/data-group="done"/g)).toHaveLength(12);
		expect(threads).toContain("data-seen-key=");
		const hydrated = sections(view(true)).threads;
		expect(hydrated).not.toContain("data-done-overflow");
		expect(hydrated.match(/data-group="done"/g)).toHaveLength(5);
	});

	it("while hydrating, sends only the Settled rows this browser may have pinned, with the full count", () => {
		const settled = (html: string) =>
			[
				...sections(html).threads.matchAll(/data-chat-id="([^"]+)"[^>]*/g),
			].flatMap(([row, id]) =>
				row.includes("data-done-overflow") && id ? [id] : [],
			);
		const all = settled(view(false));
		expect(all).toHaveLength(7);
		const last = all.at(-1) ?? "";
		const count = /Settled<\/span><span class="sidebar-status-count">7</;
		const none = view(false, { savedPins: [] });
		expect(settled(none)).toEqual([]);
		expect(none).toMatch(count);
		const one = view(false, { savedPins: [last.slice(0, 8)] });
		expect(settled(one)).toEqual([last]);
		// Once hydrated the saved pins decide, as before.
		expect(view(true, { savedPins: [] })).toBe(view(true));
	});

	it("shows the project's last activity as the age when nothing needs the person", () => {
		const calm: SidebarChat[] = [
			{ id: "y2", title: "Y²", role: "y2", updatedAt: at },
			{ id: "t1", title: "Calm", updatedAt: "2026-10-21T00:00:00Z" },
		];
		const { y2 } = sections(
			view(true, {
				chats: calm,
				projectChats: [{ project: alpha, chats: calm }],
				projects: [alpha],
			}),
		);
		expect(y2).toContain('class="sidebar-chat-age"');
		expect(y2).toContain("All idle · 1 thread");
		expect(y2).not.toContain('data-status="asking"');
		expect(y2).not.toContain('data-live="true"');
	});

	it("keeps the open thread out of Settled", () => {
		const html = view(true, { selectedChatId: "t0" });
		const { threads } = sections(html);
		expect(threads).toContain(">Thread 0<");
		expect(threads).toContain(
			'<span>Settled</span><span class="sidebar-status-count">6</span>',
		);
	});

	it("puts a pinned thread first among its status group (CSS order lifts the pin)", () => {
		(globalThis as { window?: unknown }).window = {
			localStorage: {
				getItem: (key: string) =>
					key === "ytimesy-pinned-chats" ? JSON.stringify(["t0"]) : null,
				setItem: () => undefined,
			},
		};
		const html = renderToStaticMarkup(
			<RenderAsHydrated value>
				<ProjectSidebar
					projects={[alpha]}
					projectsLoading={false}
					selectedProjectId="alpha"
					onSelectProject={() => undefined}
					expanded
					onToggle={() => undefined}
					onAddProject={() => undefined}
					chats={alphaChats}
					onNewChat={() => undefined}
					projectChats={[{ project: alpha, chats: alphaChats }]}
				/>
			</RenderAsHydrated>,
		);
		const { threads } = sections(html);
		expect(threads).toContain('data-pinned="true"');
		expect(threads).toContain('aria-label="Unpin Thread 0"');
		// The oldest finished thread, pinned, stays in view (not in Settled).
		expect(threads.indexOf(">Thread 0<")).toBeLessThan(
			threads.indexOf("sidebar-settled"),
		);
	});

	it("with several Y projects each has a Super agent row, and there is a single + for the open project", () => {
		const second: SidebarChat[] = [
			{ id: "y2b", title: "Y²", role: "y2", updatedAt: at },
			{ id: "bt", title: "Beta thread", updatedAt: at },
		];
		const html = view(true, {
			projectChats: [
				{ project: alpha, chats: alphaChats },
				{ project: beta, chats: second },
			],
		});
		expect(html.match(/data-role="y2"/g)).toHaveLength(2);
		expect(html.match(/aria-label="New chat in /g)).toHaveLength(1);
		expect(html).not.toContain("sidebar-list-header");
	});

	it("says there are no threads for a Y project that has none", () => {
		const html = view(true, {
			projects: [alpha],
			chats: [alphaChats[0] as SidebarChat],
			projectChats: [{ project: alpha, chats: [alphaChats[0] as SidebarChat] }],
		});
		expect(html).toContain("No threads yet.");
		expect(html).toContain("<span>No threads yet</span>");
	});
});

describe("Y² and Threads (styles)", () => {
	const css = readFileSync(
		new URL("../../styles.css", import.meta.url),
		"utf8",
	);
	it("draws Y²'s Y as tall as a thread's Y at the same size", () => {
		// A thread's Y is 28 of the 32 units of its drawing; Y²'s drawing is 38
		// tall to make room for the exponent, so it is drawn 38/32 as tall.
		expect(css).toMatch(
			/\.y2-mark \{[^}]*height: calc\(var\(--y2m\) \* 38 \/ 32\);[^}]*width: calc\(var\(--y2m\) \* 40 \/ 32\);/,
		);
		expect(css).toMatch(
			/\.thread-mark \{[^}]*height: var\(--thread-mark, 16px\);/,
		);
	});

	it("drops the nested branch, guide line, indent and fold properties", () => {
		for (const gone of [
			".sidebar-y2-branch",
			".sidebar-y2-threads",
			".sidebar-y2-toggle",
			".sidebar-y2-label",
			"--y2-branch",
			"--y2-chevron",
			"--y2-toggle-shown",
			".sidebar-section-label",
		])
			expect(css).not.toContain(gone);
		expect(css).not.toMatch(/\.sidebar-y2 \{/);
	});

	it("lays a thread out flat in a grid: no indent, a second line, the PR bottom right", () => {
		expect(css).toMatch(
			/\.sidebar-chat-row\[data-variant="thread"\] \{[^}]*display: grid;/,
		);
		expect(css).toMatch(/\.sidebar-chat-meta-end \{[^}]*grid-row: 2;/);
		expect(css).toMatch(/\.sidebar-settled-list \[data-done-overflow\] \{/);
	});
});

describe("a Y project is a Y project before its chats load", () => {
	const alphaY: Project = { ...alpha, yEnabled: true };
	const betaY: Project = { ...beta, yEnabled: true };
	const loading = (projects: Project[], extra = {}) =>
		render(true, {
			projects,
			chats: [],
			projectChats: projects.map((p) => ({ project: p, chats: [] })),
			...extra,
		});

	it("draws the Super agent section with a placeholder row while the list has not arrived", () => {
		const html = loading([alphaY, beta]);
		expect(html).toContain('data-section="y2"');
		expect(html).toContain('data-pending="true"');
		// Only Y projects get a Super agent row.
		expect(html.match(/data-role="y2"/g)).toHaveLength(1);
		expect(html).not.toContain('data-section="project"');
	});

	it("keeps the same layout when the list fails: still no plain Alpha", () => {
		const html = loading([alphaY]);
		expect(html).toContain('data-pending="true"');
		expect(html).not.toContain('data-section="project"');
	});

	it("a computer's project whose Super agent has not run yet: its row is ready to open, not 'Getting ready' or 'Loading…'", () => {
		const local: Project = {
			...alpha,
			id: "local-0123456789abcdef",
			yEnabled: true,
			ySquaredId: null,
			ySquaredIds: ["computer-y2"],
		};
		const thread = {
			id: "t1",
			title: "A thread",
			updatedAt: "2026-10-20T00:00:00Z",
		};
		const html = render(true, {
			projects: [local],
			chats: [thread],
			projectChats: [{ project: local, chats: [thread] }],
		});
		expect(html).toContain('data-pending="true"');
		expect(html).not.toContain("Getting ready");
		expect(html).not.toContain("Loading…");
	});

	it("swaps the placeholder for the real Super agent row when the list arrives, without changing layout", () => {
		const html = render(true, {
			projects: [alphaY, beta],
			chats: [
				{
					id: "y2",
					title: "Y²",
					role: "y2",
					updatedAt: "2026-10-20T00:00:00Z",
				},
				{ id: "t1", title: "A thread", updatedAt: "2026-10-20T00:00:00Z" },
			],
			projectChats: [
				{
					project: alphaY,
					chats: [
						{
							id: "y2",
							title: "Y²",
							role: "y2",
							updatedAt: "2026-10-20T00:00:00Z",
						},
						{ id: "t1", title: "A thread", updatedAt: "2026-10-20T00:00:00Z" },
					],
				},
				{ project: beta, chats: [] },
			],
		});
		expect(html).toContain('data-section="y2"');
		expect(html).toContain('data-section="threads"');
		expect(html).not.toContain('data-pending="true"');
	});

	it("with two Y projects still loading, each has its Super agent placeholder", () => {
		const html = loading([alphaY, betaY]);
		expect(html.match(/data-pending="true"/g)).toHaveLength(2);
		expect(html.match(/data-section="y2"/g)).toHaveLength(1);
		expect(html).not.toContain('data-section="project"');
	});

	it("a plain project has no Super agent row", () => {
		const html = loading([alpha, beta]);
		expect(html).not.toContain('data-pending="true"');
		expect(html).not.toContain('data-section="y2"');
	});

	it("a project with Y on whose Super agent chat is not listed yet still shows its row", () => {
		const html = loading([alphaY, betaY]);
		expect(html).toContain("Getting ready");
		expect(html).not.toContain("Appears with its first thread");
		// Never an endless, unclickable Loading… row: it opens the project.
		expect(html).not.toMatch(/data-pending="true"[^>]*>\s*<div/);
		expect(html).toMatch(/data-pending="true"[^>]*>\s*<button/);
	});

	it("opens the Super agent from the loading row once the project carries its id", () => {
		const withId: Project = { ...alphaY, ySquaredId: "super-1" };
		const html = loading([withId, beta]);
		expect(html).toContain('data-pending="true"');
		expect(html).toMatch(
			/data-pending="true"[^>]*>\s*<button[^>]*class="sidebar-chat"/,
		);
	});

	it("a project added just now has its Super agent at once: no waiting for a first thread, no dead Loading… row", () => {
		const html = loading([{ ...alphaY, ySquaredId: "super-1" }, beta]);
		expect(html).toContain("No threads yet");
		expect(html).not.toContain("Loading…");
		expect(html).not.toContain("Appears with its first thread");
	});
});

describe("Threads view: group by and sort", () => {
	function renderWithSavedView(view: object, hydrated = true) {
		const storage: Record<string, string> = {
			"ytimesy-sidebar-view": JSON.stringify(view),
		};
		(globalThis as { window?: unknown }).window = {
			localStorage: {
				getItem: (key: string) => storage[key] ?? null,
				setItem: () => undefined,
			},
		};
		return renderToStaticMarkup(
			<RenderAsHydrated value={hydrated}>
				<ProjectSidebar
					projects={[alpha, beta]}
					projectsLoading={false}
					selectedProjectId="alpha"
					onSelectProject={() => undefined}
					expanded
					onToggle={() => undefined}
					onAddProject={() => undefined}
					chats={projectChats[0].chats}
					onNewChat={() => undefined}
					projectChats={projectChats}
				/>
			</RenderAsHydrated>,
		);
	}

	it("has a view menu in the Threads header with no native select", () => {
		const html = render();
		expect(html).toContain('aria-label="Group and sort threads"');
		expect(html).not.toContain("<select");
	});

	it("renders the default arrangement until hydrated, whatever is saved", () => {
		const html = renderWithSavedView({ groupBy: "project" }, false);
		expect(html).toContain('data-group-name="done"');
		expect(html).not.toContain('data-group-name="project"');
	});

	it("groups by project once hydrated, a heading per project, projects by activity", () => {
		const html = renderWithSavedView({ groupBy: "project" });
		expect(html).not.toContain('data-group-name="done"');
		expect(html).toContain('data-group-name="project"');
		expect(
			html.indexOf('data-group-name="project" data-project-id="beta"'),
		).toBeLessThan(
			html.indexOf('data-group-name="project" data-project-id="alpha"'),
		);
	});

	it("sorts projects by name when asked", () => {
		const html = renderWithSavedView({
			groupBy: "project",
			projectSort: "name",
		});
		expect(
			html.indexOf('data-group-name="project" data-project-id="alpha"'),
		).toBeLessThan(
			html.indexOf('data-group-name="project" data-project-id="beta"'),
		);
	});

	it("never says Imported", () => {
		expect(renderWithSavedView({ groupBy: "project" })).not.toMatch(
			/imported/i,
		);
	});
});
