import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listChats } from "./chat-reads.ts";
import { localY2Source } from "./local-y2-source.ts";
import { ChatStore, localY2ChatId } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-superagents-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const listed = () => {
	const list = listChats(store);
	if (!("chats" in list)) throw new Error("the chat list is unavailable");
	return list.chats;
};

describe("several Super agents in a project of this computer", () => {
	it("a project made before keeps its one Super agent, unnamed, as the primary", () => {
		const project = store.addLocalProject("/code/shop-app");
		expect(project.superAgents).toEqual([
			{
				id: localY2ChatId(project.id),
				projectId: project.id,
				name: null,
				role: null,
				rank: 0,
				askFirst: false,
			},
		]);
		expect(
			listed()
				.filter((chat) => chat.role === "y2")
				.map((chat) => chat.id),
		).toEqual([localY2ChatId(project.id)]);
	});

	it("adds a second one with a name and a role; it is listed as a Super agent and reads the project's threads", () => {
		const project = store.addLocalProject("/code/shop-app");
		const added = store.addLocalSuperAgent(project.id, {
			name: "Scout",
			role: "research",
		});
		expect(added).toMatchObject({ name: "Scout", role: "research", rank: 1 });
		const again = store.localProjects()[0];
		expect(again?.superAgents.map((agent) => agent.name)).toEqual([
			null,
			"Scout",
		]);
		const row = listed().find((chat) => chat.id === added.id);
		expect(row).toMatchObject({
			role: "y2",
			projectId: project.id,
			superAgentName: "Scout",
			superAgentRole: "research",
		});
		expect(store.localY2Project(added.id)?.id).toBe(project.id);
		const source = localY2Source(store, project.id, added.id);
		expect(source?.y2ChatId).toBe(added.id);
		// Neither Super agent is one of the threads it reads.
		expect(source?.threads().map((thread) => thread.id)).toEqual([]);
	});

	it("renames it, changes its role and ask-first; the primary may get a name and role too", () => {
		const project = store.addLocalProject("/code/shop-app");
		const added = store.addLocalSuperAgent(project.id, { name: "Scout" });
		store.updateLocalSuperAgent(added.id, {
			name: "Finder",
			role: "release notes",
			askFirst: true,
		});
		store.updateLocalSuperAgent(localY2ChatId(project.id), { role: "lead" });
		const agents = store.localProjects()[0]?.superAgents ?? [];
		expect(agents[0]).toMatchObject({ name: null, role: "lead", rank: 0 });
		expect(agents[1]).toMatchObject({
			name: "Finder",
			role: "release notes",
			askFirst: true,
		});
		store.updateLocalSuperAgent(added.id, { role: "" });
		expect(store.localProjects()[0]?.superAgents[1]?.role).toBeNull();
	});

	it("reorders the added ones and removes one; the primary stays first and cannot go", () => {
		const project = store.addLocalProject("/code/shop-app");
		const a = store.addLocalSuperAgent(project.id, { name: "A" });
		const b = store.addLocalSuperAgent(project.id, { name: "B" });
		expect(store.moveLocalSuperAgent(b.id, "up")).toBe(true);
		expect(
			store.localProjects()[0]?.superAgents.map((agent) => agent.name),
		).toEqual([null, "B", "A"]);
		expect(store.removeLocalSuperAgent(localY2ChatId(project.id))).toBe(false);
		expect(store.removeLocalSuperAgent(a.id)).toBe(true);
		expect(
			store.localProjects()[0]?.superAgents.map((agent) => agent.name),
		).toEqual([null, "B"]);
		expect(listed().some((chat) => chat.id === a.id)).toBe(false);
		expect(store.localY2Project(a.id)).toBeNull();
	});

	it("archives the project's first one: no new one comes, the others and the threads stay, and it can be restored", () => {
		const project = store.addLocalProject("/code/shop-app");
		const primary = localY2ChatId(project.id);
		const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
		store.updateLocalSuperAgent(primary, { role: "lead" });
		const now = () => store.localProjects()[0];
		expect(now()?.archivedSuperAgents).toEqual([]);
		expect(store.archiveLocalSuperAgent(primary)).toBe(true);
		expect(now()?.superAgents.map((agent) => agent.id)).toEqual([scout.id]);
		expect(now()?.archivedSuperAgents.map((agent) => agent.id)).toEqual([
			primary,
		]);
		expect(now()?.y2).toBe(true);
		expect(store.localY2Project(primary)).toBeNull();
		// Opening the folder again makes no new one.
		expect(
			store.addLocalProject("/code/shop-app").superAgents.map((a) => a.id),
		).toEqual([scout.id]);
		// An archived one is archived once.
		expect(store.archiveLocalSuperAgent(primary)).toBe(false);
		expect(store.restoreLocalSuperAgent(primary)).toBe(project.id);
		expect(now()?.superAgents.map((agent) => agent.role)).toEqual([
			"lead",
			null,
		]);
		// A project taken off and added anew starts with its Super agent.
		store.archiveLocalSuperAgent(primary);
		store.removeLocalProject(project.id);
		expect(
			store.addLocalProject("/code/shop-app").superAgents.map((a) => a.id),
		).toContain(primary);
	});

	it("archives an added one and restores it with its chat; the primary's row stays", () => {
		const project = store.addLocalProject("/code/shop-app");
		const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
		const names = () =>
			store.localProjects()[0]?.superAgents.map((agent) => agent.name);
		expect(store.archiveLocalSuperAgent(scout.id)).toBe(true);
		expect(names()).toEqual([null]);
		// Hidden from the lists and from wakes (it is no longer one of the project's agents).
		expect(listed().some((chat) => chat.id === scout.id)).toBe(false);
		expect(store.localY2Project(scout.id)).toBeNull();
		expect(store.restoreLocalSuperAgent(scout.id)).toBe(project.id);
		expect(names()).toEqual([null, "Scout"]);
		expect(listed().some((chat) => chat.id === scout.id)).toBe(true);
		// A removed one cannot come back as an archived one.
		expect(store.removeLocalSuperAgent(scout.id)).toBe(true);
		expect(store.restoreLocalSuperAgent(scout.id)).toBeNull();
	});
});
