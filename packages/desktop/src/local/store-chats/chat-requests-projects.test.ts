import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answerChatsRequest, parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
const opened: ChatStore[] = [];
const openStore = () => {
	const store = ChatStore.open(dir, KEY);
	opened.push(store);
	return store;
};
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-projreq-"));
});
afterEach(() => {
	for (const store of opened.splice(0)) {
		try {
			store.close();
		} catch {
			// Already closed by the test.
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

it("takes the project requests with exactly their fields", () => {
	expect(parseChatsRequest({ op: "projects" })).toEqual({ op: "projects" });
	expect(parseChatsRequest({ op: "add-project", folder: "/work/a" })).toEqual({
		op: "add-project",
		folder: "/work/a",
	});
	expect(parseChatsRequest({ op: "add-project", folder: "" })).toBeNull();
	expect(parseChatsRequest({ op: "add-project" })).toBeNull();
	expect(
		parseChatsRequest({ op: "set-project-y2", id: "local-abc", on: false }),
	).toEqual({ op: "set-project-y2", id: "local-abc", on: false });
	expect(parseChatsRequest({ op: "remove-project", id: "local-abc" })).toEqual({
		op: "remove-project",
		id: "local-abc",
	});
	expect(parseChatsRequest({ op: "remove-project", id: 4 })).toBeNull();
});

it("lists, makes, changes and removes a project through the store", () => {
	const store = openStore();
	const made = answerChatsRequest(store, {
		op: "add-project",
		folder: "/work/shop-app",
	}) as { id: string; name: string };
	expect(made.name).toBe("shop-app");
	const listed = answerChatsRequest(store, { op: "projects" }) as unknown as {
		projects: { id: string; name: string; y2: boolean }[];
	};
	expect(listed.projects.map((p) => p.id)).toEqual([made.id]);
	expect(
		answerChatsRequest(store, {
			op: "set-project-y2",
			id: made.id,
			on: false,
		}),
	).toBe(true);
	expect(
		(
			answerChatsRequest(store, { op: "projects" }) as unknown as {
				projects: { y2: boolean }[];
			}
		).projects[0]?.y2,
	).toBe(false);
	expect(answerChatsRequest(store, { op: "remove-project", id: made.id })).toBe(
		true,
	);
	expect(
		(
			answerChatsRequest(store, { op: "projects" }) as unknown as {
				projects: unknown[];
			}
		).projects,
	).toEqual([]);
});

it("says nothing is there when the store is not open", () => {
	expect(answerChatsRequest(null, { op: "projects" })).toEqual({
		projects: [],
	});
	expect(
		answerChatsRequest(null, { op: "add-project", folder: "/work/a" }),
	).toBeNull();
	expect(
		answerChatsRequest(null, { op: "remove-project", id: "local-abc" }),
	).toBe(false);
});

it("add-project carries an explicit 'no Super agent' and nothing else", () => {
	expect(
		parseChatsRequest({ op: "add-project", folder: "/work/a", y2: false }),
	).toEqual({ op: "add-project", folder: "/work/a", y2: false });
	expect(
		parseChatsRequest({ op: "add-project", folder: "/work/a", y2: "no" }),
	).toEqual({ op: "add-project", folder: "/work/a" });
});
