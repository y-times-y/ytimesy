import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { Project } from "#/domain/projects";
import { ProjectSidebar } from "./project-sidebar";
import type { ThreadCardData } from "./thread-hover-card";

/** The card as opened: static markup never opens the real one. */
const cards: ThreadCardData[] = [];
vi.mock("./thread-hover-card", () => ({
	ThreadHoverCard: ({ data }: { data: ThreadCardData }) => {
		cards.push(data);
		return null;
	},
}));

const alpha = {
	id: "alpha",
	name: "Alpha",
	repositoryId: 1,
	installationId: 1,
	fullName: "acme/alpha",
	branch: "main",
} as Project;
const START = Date.parse("2026-12-31T20:00:00Z");

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	cards.length = 0;
});

it("an open card counts from its own clock, not the sidebar's once-a-minute one", () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", {
		localStorage: { getItem: () => null, setItem: () => undefined },
	});
	const chats = [
		{
			id: "a1",
			title: "Busy",
			turnStatus: "running" as const,
			workingSince: new Date(START).toISOString(),
		},
	];
	vi.setSystemTime(START - 5_000);
	renderToStaticMarkup(
		<ProjectSidebar
			projects={[alpha]}
			projectsLoading={false}
			selectedProjectId="alpha"
			onSelectProject={() => undefined}
			expanded
			onToggle={() => undefined}
			onAddProject={() => undefined}
			chats={chats}
			onNewChat={() => undefined}
			projectChats={[{ project: alpha, chats }]}
			onOpenMemory={() => undefined}
		/>,
	);
	// The sidebar was last drawn before the turn began; the card opens later.
	vi.setSystemTime(START + 50_000);
	expect(cards).toHaveLength(1);
	expect(renderToStaticMarkup(<p>{cards[0]?.status}</p>)).toBe(
		"<p>Working · 50s</p>",
	);
});
