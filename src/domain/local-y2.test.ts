import { expect, it } from "vitest";
import type {
	LocalChatListEntry,
	LocalProjectEntry,
} from "./local-chat-reads";
import { withLocalChats } from "./local-chat-reads";
import { localProjectToProject } from "./local-projects";
import { recentY2Chats } from "./sidebar-chats";

const project: LocalProjectEntry = {
	id: "local-0123456789abcdef",
	name: "shop-app",
	folder: "/work/shop-app",
	y2: true,
	y2ChatId: "11111111-1111-4111-8111-111111111111",
};

const entry = (over: Partial<LocalChatListEntry>): LocalChatListEntry => ({
	id: "c1",
	title: "Fix the cart",
	folder: "/work/shop-app",
	projectId: project.id,
	localOnly: true,
	state: "idle",
	updatedAt: 1_700_000_000_000,
	itemsRev: 1,
	complete: true,
	...over,
});

it("lists a local project as one with its Y2, when it has one", () => {
	expect(localProjectToProject(project)).toMatchObject({
		id: project.id,
		yEnabled: true,
		ySquaredId: null,
		ySquaredIds: [project.y2ChatId],
	});
	expect(localProjectToProject({ ...project, y2: false })).toMatchObject({
		yEnabled: false,
		ySquaredIds: [],
	});
});

it("lists the project's Y2 as a Super agent row of this computer, and its threads as threads of it", () => {
	const chats = withLocalChats(
		[],
		[
			entry({ id: project.y2ChatId, title: "shop-app", role: "y2" }),
			entry({ id: "c1" }),
		],
		project.id,
	);
	const y2 = chats.find((chat) => chat.id === project.y2ChatId);
	expect(y2).toMatchObject({
		role: "y2",
		chatRole: "y2",
		executionPlace: "device",
		deviceId: "this-computer",
	});
	const thread = chats.find((chat) => chat.id === "c1");
	expect(thread).toMatchObject({
		executionPlace: "device",
		deviceId: "this-computer",
	});
	expect(thread).not.toHaveProperty("role");
	const rows = recentY2Chats([{ project: { id: project.id }, chats }]);
	expect(rows.map((row) => row.chat.id)).toEqual([project.y2ChatId]);
});
