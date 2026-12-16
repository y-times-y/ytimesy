import { describe, expect, it } from "vitest";
import {
	createSidebarGroup,
	parseSidebarGroups,
	placedChatIds,
	placeSidebarNode,
	removeSidebarGroup,
	renameSidebarGroup,
} from "./sidebar-groups";

describe("sidebar groups", () => {
	it("nests a chat under a group and then under another chat", () => {
		const { tree, id } = createSidebarGroup([], "Release", "g1");
		const grouped = placeSidebarNode(tree, "thread-1", id, "chat");
		const nested = placeSidebarNode(grouped, "y2", "thread-1", "chat");
		expect(placedChatIds(nested)).toEqual(new Set(["thread-1", "y2"]));
		expect(nested[0]).toMatchObject({
			id: "g1",
			children: [{ id: "thread-1", children: [{ id: "y2" }] }],
		});
	});

	it("sends a chat back to its section and keeps what was under it", () => {
		const tree = placeSidebarNode(
			placeSidebarNode(
				createSidebarGroup([], "Release", "g1").tree,
				"thread-1",
				"g1",
				"chat",
			),
			"y2",
			"thread-1",
			"chat",
		);
		const back = placeSidebarNode(tree, "thread-1", null, "chat");
		expect(placedChatIds(back)).toEqual(new Set(["y2"]));
		expect(back).toMatchObject([{ id: "g1", children: [{ id: "y2" }] }]);
	});

	it("refuses a drop into itself and a junk save", () => {
		const { tree } = createSidebarGroup([], "Release", "g1");
		const withChild = placeSidebarNode(tree, "g2", "g1", "group");
		expect(placeSidebarNode(withChild, "g1", "g2", "group")).toEqual(withChild);
		expect(parseSidebarGroups('[{"kind":"nope"}]')).toEqual([]);
		expect(renameSidebarGroup(tree, "g1", "Ship")).toMatchObject([
			{ name: "Ship" },
		]);
		expect(
			removeSidebarGroup(placeSidebarNode(tree, "a", "g1", "chat"), "g1"),
		).toEqual([{ kind: "chat", id: "a", children: [] }]);
	});
});
