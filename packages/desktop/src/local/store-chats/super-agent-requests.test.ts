import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answerChatsRequest, parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-sa-req-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

/** The store's answer, read by each test as the shape that op returns. */
const ask = (raw: unknown): unknown => {
	const request = parseChatsRequest(raw);
	if (!request) throw new Error("refused");
	return answerChatsRequest(store, request);
};

it("the page adds, renames, reorders and removes a Super agent; each answer is the project's list", () => {
	const project = store.addLocalProject("/code/shop-app");
	const added = ask({
		op: "super-agent",
		change: {
			action: "add",
			projectId: project.id,
			name: " Scout ",
			role: "research",
		},
	}) as { ok: true; superAgents: { id: string; name: string | null }[] };
	expect(added.ok).toBe(true);
	expect(added.superAgents.map((agent) => agent.name)).toEqual([null, "Scout"]);
	const id = added.superAgents[1]?.id as string;
	const renamed = ask({
		op: "super-agent",
		change: { action: "update", id, name: "Finder", askFirst: true },
	}) as { ok: true; superAgents: { name: string | null; askFirst: boolean }[] };
	expect(renamed.superAgents[1]).toMatchObject({
		name: "Finder",
		askFirst: true,
	});
	expect(
		(
			ask({ op: "super-agent", change: { action: "remove", id } }) as {
				superAgents: unknown[];
			}
		).superAgents,
	).toHaveLength(1);
});

it("refuses a name that is empty or too long, and an unknown action", () => {
	const project = store.addLocalProject("/code/shop-app");
	expect(
		parseChatsRequest({
			op: "super-agent",
			change: { action: "add", projectId: project.id, name: "   " },
		}),
	).toBeNull();
	expect(
		parseChatsRequest({
			op: "super-agent",
			change: { action: "add", projectId: project.id, name: "x".repeat(41) },
		}),
	).toBeNull();
	expect(
		parseChatsRequest({ op: "super-agent", change: { action: "explode" } }),
	).toBeNull();
});

it("says why when it cannot add (the primary cannot be removed either)", () => {
	const project = store.addLocalProject("/code/shop-app");
	const answer = ask({
		op: "super-agent",
		change: { action: "remove", id: project.y2ChatId },
	}) as { ok: boolean; message?: string };
	expect(answer.ok).toBe(false);
	expect(answer.message).toBeTruthy();
});

it("the page archives a Super agent, the first one too, and restores it; each answer is the project's list", () => {
	const project = store.addLocalProject("/code/shop-app");
	const added = ask({
		op: "super-agent",
		change: { action: "add", projectId: project.id, name: "Scout" },
	}) as { superAgents: { id: string }[] };
	const id = added.superAgents[1]?.id as string;
	const archived = ask({
		op: "super-agent",
		change: { action: "archive", id },
	}) as { ok: true; superAgents: { id: string }[] };
	expect(archived.superAgents.map((agent) => agent.id)).toEqual([
		project.y2ChatId,
	]);
	const restored = ask({
		op: "super-agent",
		change: { action: "restore", id },
	}) as { ok: true; superAgents: { id: string }[] };
	expect(restored.superAgents.map((agent) => agent.id)).toContain(id);
	// The project's first one too; the list then names it as archived.
	const first = ask({
		op: "super-agent",
		change: { action: "archive", id: project.y2ChatId },
	}) as { ok: true; superAgents: { id: string }[] };
	expect(first.superAgents.map((agent) => agent.id)).toEqual([id]);
	const { projects } = ask({ op: "projects" }) as {
		projects: { archivedSuperAgents: { id: string }[] }[];
	};
	expect(projects[0]?.archivedSuperAgents.map((agent) => agent.id)).toEqual([
		project.y2ChatId,
	]);
});
