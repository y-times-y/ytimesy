import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-localproj-"));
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

it("keeps a local project by its folder: the name is the folder's, the id is stable", () => {
	const store = openStore();
	const first = store.addLocalProject("/work/shop-app");
	expect(first.name).toBe("shop-app");
	expect(first.folder).toBe("/work/shop-app");
	expect(first.y2).toBe(true);
	expect(first.id).toMatch(/^local-[0-9a-f]{16}$/);
	// The same folder is the same project, however it is spelled.
	expect(store.addLocalProject("/work/shop-app/").id).toBe(first.id);
	expect(store.localProjects()).toHaveLength(1);
	expect(store.addLocalProject("/work/other").id).not.toBe(first.id);
	// Its Y2 chat has an id of its own: a UUID, the same every time, different per project.
	expect(first.y2ChatId).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
	);
	expect(store.localProjects().find((p) => p.id === first.id)?.y2ChatId).toBe(
		first.y2ChatId,
	);
	expect(store.addLocalProject("/work/other").y2ChatId).not.toBe(
		first.y2ChatId,
	);
});

it("holds the project after a restart and never writes the folder in the clear", () => {
	const store = openStore();
	const project = store.addLocalProject("/work/secret-client-name");
	store.close();
	opened.splice(0);
	const again = openStore();
	expect(again.localProjects().map((p) => p.id)).toEqual([project.id]);
	expect(again.localProjects()[0]?.name).toBe("secret-client-name");
	again.close();
	opened.splice(0);
	const files = fs.readdirSync(dir).filter((name) => name.endsWith(".db"));
	expect(files.length).toBeGreaterThan(0);
	for (const name of files) {
		const raw = fs.readFileSync(path.join(dir, name));
		expect(raw.includes(Buffer.from("secret-client-name"))).toBe(false);
	}
});

it("turns the project's Y2 off and on, and removes the project", () => {
	const store = openStore();
	const { id } = store.addLocalProject("/work/a");
	expect(store.setLocalProjectY2(id, false)).toBe(true);
	expect(store.localProjects()[0]?.y2).toBe(false);
	expect(store.setLocalProjectY2("local-nothing", true)).toBe(false);
	expect(store.removeLocalProject(id)).toBe(true);
	expect(store.localProjects()).toEqual([]);
	expect(store.removeLocalProject(id)).toBe(false);
});
