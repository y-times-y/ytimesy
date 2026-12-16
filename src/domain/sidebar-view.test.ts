import { describe, expect, it } from "vitest";
import type { SidebarChat } from "./sidebar-chats";
import {
	DEFAULT_SIDEBAR_VIEW,
	isDefaultSidebarView,
	PROJECT_GROUP_VISIBLE,
	parseSidebarView,
	projectThreadGroups,
	sidebarViewStorageValue,
	sortThreadRows,
	uniqueThreadRows,
} from "./sidebar-view";

const project = (id: string, name = id) => ({
	id,
	name,
	fullName: `org/${name}`,
});
const row = (
	id: string,
	p: ReturnType<typeof project>,
	extra: Partial<SidebarChat> = {},
) => ({ chat: { id, title: id, ...extra } as SidebarChat, project: p });

const a = project("a", "Alpha");
const b = project("b", "beta");
const c = project("c", "Gamma");

describe("parseSidebarView", () => {
	it("defaults on nothing, junk or unknown values", () => {
		expect(parseSidebarView(null)).toEqual(DEFAULT_SIDEBAR_VIEW);
		expect(parseSidebarView("{")).toEqual(DEFAULT_SIDEBAR_VIEW);
		expect(parseSidebarView('"x"')).toEqual(DEFAULT_SIDEBAR_VIEW);
		expect(parseSidebarView('{"groupBy":"zzz","threadSort":9}')).toEqual(
			DEFAULT_SIDEBAR_VIEW,
		);
	});
	it("keeps each valid field and defaults the rest", () => {
		expect(
			parseSidebarView('{"groupBy":"project","threadSort":"name"}'),
		).toEqual({
			groupBy: "project",
			threadSort: "name",
			projectSort: "activity",
		});
	});
	it("round-trips the stored value", () => {
		const view = {
			groupBy: "project",
			threadSort: "created",
			projectSort: "name",
		} as const;
		expect(parseSidebarView(sidebarViewStorageValue(view))).toEqual(view);
	});
	it("knows the default", () => {
		expect(isDefaultSidebarView(DEFAULT_SIDEBAR_VIEW)).toBe(true);
		expect(
			isDefaultSidebarView({ ...DEFAULT_SIDEBAR_VIEW, threadSort: "name" }),
		).toBe(false);
	});
});

describe("uniqueThreadRows", () => {
	it("lists each chat once, keeping its first row (the list is already in order)", () => {
		const first = row("x", a, { title: "Fix the lost cent" });
		const listed = uniqueThreadRows([
			first,
			row("y", a),
			row("x", a, { title: "Fix the lost cent" }),
			row("x", b),
		]);
		expect(listed.map((r) => r.chat.id)).toEqual(["x", "y"]);
		expect(listed[0]).toBe(first);
	});
});

describe("sortThreadRows", () => {
	const rows = [
		row("x", a, {
			updatedAt: "2026-01-02T00:00:00Z",
			createdAt: "2026-01-01T00:00:00Z",
			title: "zebra",
		}),
		row("y", a, {
			updatedAt: "2026-01-03T00:00:00Z",
			createdAt: "2025-12-01T00:00:00Z",
			title: "Apple 10",
		}),
		row("z", b, {
			updatedAt: "2026-01-01T00:00:00Z",
			createdAt: "2026-01-05T00:00:00Z",
			title: "apple 9",
		}),
	];
	const ids = (list: { chat: SidebarChat }[]) => list.map((r) => r.chat.id);
	it("activity: newest first", () => {
		expect(ids(sortThreadRows(rows, "activity", []))).toEqual(["y", "x", "z"]);
	});
	it("created: newest first, falling back to activity", () => {
		expect(ids(sortThreadRows(rows, "created", []))).toEqual(["z", "x", "y"]);
		const noCreated = [
			row("p", a, { updatedAt: "2026-01-01T00:00:00Z" }),
			row("q", a, { updatedAt: "2026-02-01T00:00:00Z" }),
		];
		expect(ids(sortThreadRows(noCreated, "created", []))).toEqual(["q", "p"]);
	});
	it("name: A to Z, case-blind, numbers by value", () => {
		expect(ids(sortThreadRows(rows, "name", []))).toEqual(["z", "y", "x"]);
	});
	it("pins stay on top in every sort and the input is untouched", () => {
		const before = [...rows];
		expect(ids(sortThreadRows(rows, "name", ["x"]))).toEqual(["x", "z", "y"]);
		expect(rows).toEqual(before);
	});
	it("ties keep their order", () => {
		const tie = [
			row("1", a, { title: "same" }),
			row("2", a, { title: "same" }),
		];
		expect(ids(sortThreadRows(tie, "name", []))).toEqual(["1", "2"]);
	});
});

describe("projectThreadGroups", () => {
	const done = () => "done" as const;
	const rows = [
		row("a1", a, {
			updatedAt: "2026-01-03T00:00:00Z",
			createdAt: "2026-01-03T00:00:00Z",
		}),
		row("b1", b, {
			updatedAt: "2026-01-09T00:00:00Z",
			createdAt: "2025-01-01T00:00:00Z",
		}),
		row("a2", a, {
			updatedAt: "2026-01-02T00:00:00Z",
			createdAt: "2026-01-02T00:00:00Z",
		}),
		row("c1", c, {
			updatedAt: "2026-01-01T00:00:00Z",
			createdAt: "2026-01-01T00:00:00Z",
		}),
	];
	const names = (groups: { project: { id: string } }[]) =>
		groups.map((g) => g.project.id);
	const run = (view: Partial<typeof DEFAULT_SIDEBAR_VIEW>) =>
		projectThreadGroups(rows, {
			view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "project", ...view },
			statusOf: done,
			pinnedIds: [],
		});
	it("orders projects by last activity", () => {
		expect(names(run({}))).toEqual(["b", "a", "c"]);
	});
	it("orders projects by name, case-blind", () => {
		expect(names(run({ projectSort: "name" }))).toEqual(["a", "b", "c"]);
	});
	it("orders projects by when their first thread started, newest first", () => {
		expect(names(run({ projectSort: "created" }))).toEqual(["a", "c", "b"]);
	});
	it("sorts threads inside a project by the thread sort", () => {
		const group = run({ threadSort: "name" }).find((g) => g.project.id === "a");
		expect(group?.shown.map((r) => r.chat.id)).toEqual(["a1", "a2"]);
	});
	it("folds finished threads past the visible count, never working ones or the open one", () => {
		const many = Array.from({ length: PROJECT_GROUP_VISIBLE + 4 }, (_, i) =>
			row(`t${i}`, a, { updatedAt: new Date(2026, 0, 30 - i).toISOString() }),
		);
		const groups = projectThreadGroups(many, {
			view: { ...DEFAULT_SIDEBAR_VIEW, groupBy: "project" },
			statusOf: (chat) => (chat.id === "t11" ? "working" : "done"),
			pinnedIds: [],
			selectedChatId: "t9",
		});
		const [group] = groups;
		const shownIds = group?.shown.map((r) => r.chat.id) ?? [];
		expect(shownIds).toContain("t11");
		expect(shownIds).toContain("t9");
		expect(group?.more.length).toBe(2);
		expect(shownIds.length + (group?.more.length ?? 0)).toBe(many.length);
	});
});
