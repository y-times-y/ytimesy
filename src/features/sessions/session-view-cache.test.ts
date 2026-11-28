import { expect, it } from "vitest";
import { MAX_REMEMBERED_VIEWS, rememberView } from "./session-view-cache";

const fill = (count: number) => {
	const map = new Map<string, string>();
	for (let index = 0; index < count; index++) map.set(`c${index}`, `v${index}`);
	return map;
};

it("keeps the newest views up to the limit and drops the least recently used", () => {
	const map = fill(MAX_REMEMBERED_VIEWS);
	rememberView(map, "new", "vNew", new Set());
	expect(map.size).toBe(MAX_REMEMBERED_VIEWS);
	expect(map.has("c0")).toBe(false);
	expect(map.get("new")).toBe("vNew");
});

it("a chat read again becomes the newest, not the oldest", () => {
	const map = fill(MAX_REMEMBERED_VIEWS);
	rememberView(map, "c0", "again", new Set());
	rememberView(map, "new", "vNew", new Set());
	expect(map.get("c0")).toBe("again");
	expect(map.has("c1")).toBe(false);
});

it("never drops a chat that is open or running", () => {
	const map = fill(MAX_REMEMBERED_VIEWS);
	rememberView(map, "new", "vNew", new Set(["c0", "c1"]));
	expect(map.has("c0")).toBe(true);
	expect(map.has("c1")).toBe(true);
	expect(map.has("c2")).toBe(false);
	expect(map.size).toBe(MAX_REMEMBERED_VIEWS);
});

it("does not grow past the limit however many chats are read", () => {
	const map = new Map<string, number>();
	for (let index = 0; index < 500; index++)
		rememberView(map, `c${index}`, index, new Set());
	expect(map.size).toBe(MAX_REMEMBERED_VIEWS);
});
