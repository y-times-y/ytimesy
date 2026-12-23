import { describe, expect, it } from "vitest";
import {
	type ComputerListAnswer,
	computerListEntries,
	computerProjects,
	computerThreadRows,
} from "./computer-sidebar";
import { withLocalChats } from "./local-chat-reads";
import { localProjectToProject } from "./local-projects";
import { localThreadRows } from "./local-thread-list";
import type { SidebarChat } from "./sidebar-chats";

const computer = { id: "device-1", name: "Studio Mac" };
const row = (
	id: string,
	over: Partial<ComputerListAnswer["rows"][number]> = {},
): ComputerListAnswer["rows"][number] => ({
	id,
	title: `Chat ${id}`,
	state: "idle",
	updatedAt: 1_765_000_000_000,
	group: "shop-app",
	...over,
});
const list = (
	rows: ComputerListAnswer["rows"],
	over: Partial<ComputerListAnswer> = {},
): ComputerListAnswer => ({ rows, groups: [], folders: [], ...over });

describe("a computer's chats in the web sidebar", () => {
	it("are the desktop's own thread rows: the same function draws both", () => {
		const answer = list([row("a"), row("b", { state: "running" })]);
		const web = computerThreadRows(computer, answer);
		// What the app on that computer builds from the same chats (its folder is a path there).
		const desktop = localThreadRows(
			computerListEntries(answer).map((entry) => ({
				...entry,
				folder: `/Users/het/code/${entry.folder}`,
			})),
		);
		expect(web.map((r) => r.chat.id)).toEqual(desktop.map((r) => r.chat.id));
		expect(web.map((r) => r.chat.title)).toEqual(
			desktop.map((r) => r.chat.title),
		);
		expect(web.map((r) => r.chat.turnStatus)).toEqual(["completed", "running"]);
		expect(web.map((r) => r.project.name)).toEqual(["shop-app", "shop-app"]);
	});

	it("say which computer holds them, so the laptop mark and a click reach that computer", () => {
		const [first] = computerThreadRows(computer, list([row("a")]));
		expect(first?.chat).toMatchObject({
			deviceId: "device-1",
			computerName: "Studio Mac",
			executionPlace: "device",
			localOnly: true,
		});
	});

	it("keep a chat with no folder under the computer's name", () => {
		const [first] = computerThreadRows(
			computer,
			list([row("a", { group: undefined })]),
		);
		expect(first?.project.name).toBe("Studio Mac");
	});

	it("keep the model a chat names and where an imported one began; a chat with no title is untitled", () => {
		const [first] = computerThreadRows(
			computer,
			list([
				row("a", {
					title: null,
					model: "claude-x",
					importedFrom: "Claude Code",
				}),
			]),
		);
		expect(first?.chat.title).toBe("Untitled session");
		expect(first?.chat.listedModelId).toBe("claude-x");
		expect(first?.chat.sourceLabel).toBe("Claude Code");
	});

	it("date a row by the computer's time", () => {
		const [first] = computerThreadRows(computer, list([row("a")]));
		expect(first?.chat.updatedAt).toBe(
			new Date(1_765_000_000_000).toISOString(),
		);
	});
});

describe("a computer's projects in the web sidebar", () => {
	const shop = {
		id: "local-0123456789abcdef",
		name: "shop-app",
		y2: true,
		y2ChatId: "11111111-1111-4111-8111-111111111111",
		folderId: "f-shop",
	};
	const withProjects = list(
		[
			row("a", { projectId: shop.id }),
			row("b", { projectId: shop.id, state: "running" }),
			row(shop.y2ChatId, { projectId: shop.id, role: "y2", title: "shop-app" }),
			// A chat in no project of the computer (a folder, or a server project the page does not list here).
			row("c", { group: "notes", projectId: "a-server-project" }),
		],
		{ projects: [shop] },
	);

	it("are the desktop's own projects, each with its Super agent, under the same ids", () => {
		const { projects } = computerProjects(computer, withProjects);
		const desktop = localProjectToProject({ ...shop, folder: "/w/shop-app" });
		expect(projects).toEqual([desktop]);
	});

	it("whose first Super agent is archived there wait for no row", () => {
		const { projects } = computerProjects(computer, {
			...withProjects,
			projects: (withProjects.projects ?? []).map((project) => ({
				...project,
				y2Archived: true as const,
			})),
		});
		expect(projects[0]).toMatchObject({ ySquaredArchived: true });
		expect(projects[0]?.archivesFirstSuperAgent).toBeUndefined();
	});

	it("list each chat under its project as the desktop's list does, naming the computer", () => {
		const { chats } = computerProjects(computer, withProjects);
		const desktop = withLocalChats<SidebarChat>(
			[],
			computerListEntries(withProjects).map((entry) => ({
				...entry,
				projectId:
					entry.id === "c" ? undefined : (entry.projectId ?? undefined),
			})),
			shop.id,
		);
		const web = chats.get(shop.id) ?? [];
		expect(web.map((chat) => chat.id)).toEqual(desktop.map((chat) => chat.id));
		expect(web.map((chat) => chat.turnStatus)).toEqual(
			desktop.map((chat) => chat.turnStatus),
		);
		expect(web.find((chat) => chat.id === shop.y2ChatId)?.role).toBe("y2");
		for (const chat of web)
			expect(chat).toMatchObject({
				deviceId: "device-1",
				computerName: "Studio Mac",
				executionPlace: "device",
			});
	});

	it("leave a chat of no listed project as a thread row under its folder", () => {
		const rows = computerThreadRows(computer, withProjects);
		expect(rows.map((r) => r.chat.id)).toEqual(["c"]);
		expect(rows[0]?.project.name).toBe("notes");
	});

	it("say which computer holds each project and the folder a new chat there starts in", () => {
		const { places } = computerProjects(computer, withProjects);
		expect(places.get(shop.id)).toEqual({
			deviceId: "device-1",
			folderId: "f-shop",
		});
	});

	it("from a computer whose app lists no projects: every chat is a thread row under its folder", () => {
		const older = list([row("a", { projectId: shop.id })]);
		expect(computerProjects(computer, older).projects).toEqual([]);
		expect(computerThreadRows(computer, older).map((r) => r.chat.id)).toEqual([
			"a",
		]);
	});
});
