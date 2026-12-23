import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { storeLiveReadHandler } from "./live-reads.ts";
import { ChatStore } from "./store.ts";

/**
 * The computer's own answer to the web's list, send, stop and place
 * (docs/design/local-only-chats.md 4.3), from the real encrypted store: rows
 * and project groups with display names only (never a path), a title search,
 * paging by an opaque cursor, and the writes handed to the computer's own
 * send, stop and folder rules.
 */
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-livecomputer-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const HIDDEN = "44444444-4444-4444-8444-444444444444";

function chat(id: string, text: string, folder?: string, at = 0) {
	const items = [
		{ kind: "userMessage", id: `u-${id}`, text },
		{ kind: "agentMessage", id: `a-${id}`, text: "done" },
	] as unknown as SessionItem[];
	store.receiveTurn({
		chatId: id,
		turnId: `t-${id}`,
		epoch: "e1",
		fromId: `u-${id}`,
		items,
		messages: [{ role: "user", content: text }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId: id,
		turnId: `t-${id}`,
		state: "completed",
		fromId: `u-${id}`,
		items,
	});
	if (folder) store.setChatMeta(id, { folder });
	void at;
}

type ListAnswer = {
	rows: {
		id: string;
		title: string | null;
		state: string;
		updatedAt: number;
		group?: string;
	}[];
	groups: { name: string; count: number }[];
	folders: { id: string; name: string }[];
	next?: string;
};

const ALLOWED = ["/Users/ada/code/app", "C:\\Users\\ada\\code\\site"];

function handlerWith(options: Record<string, unknown> = {}) {
	return storeLiveReadHandler(store, {
		computer: { folders: () => ALLOWED, ...options },
	} as never);
}

describe("the list", () => {
	it("lists chats newest first with a group name for the folder, and never a path", async () => {
		chat(A, "fix the login", "/Users/ada/code/app");
		chat(B, "write the docs", "C:\\Users\\ada\\code\\site");
		const answer = (await handlerWith().list?.({})) as ListAnswer;
		expect(answer.rows.map((row) => row.id).sort()).toEqual([A, B].sort());
		const byId = Object.fromEntries(answer.rows.map((row) => [row.id, row]));
		expect(byId[A]?.group).toBe("app");
		expect(byId[B]?.group).toBe("site");
		expect(answer.groups).toEqual(
			expect.arrayContaining([
				{ name: "app", count: 1 },
				{ name: "site", count: 1 },
			]),
		);
		const text = JSON.stringify(answer);
		expect(text).not.toContain("/Users/ada");
		expect(text).not.toContain("C:\\\\Users");
	});

	it("lists the chats the app on the computer lists: not one moved to the cloud, not one with no folder and no project", async () => {
		chat(A, "fix the login", "/Users/ada/code/app");
		chat(B, "moved to the cloud", "/Users/ada/code/app");
		store.setChatMeta(B, { movedToCloud: true, projectId: "p1" });
		chat(C, "no meta at all");
		const answer = (await handlerWith().list?.({})) as ListAnswer;
		expect(answer.rows.map((row) => row.id)).toEqual([A]);
		expect(answer.groups).toEqual([{ name: "app", count: 1 }]);
	});

	it("names the folders a new chat may start in by opaque id, never a path", async () => {
		const answer = (await handlerWith().list?.({})) as ListAnswer;
		expect(answer.folders.map((folder) => folder.name)).toEqual([
			"app",
			"site",
		]);
		for (const folder of answer.folders) {
			expect(folder.id).not.toContain("/");
			expect(folder.id).not.toContain("\\");
		}
		expect(answer.folders[0]?.id).toBe(store.folderId(ALLOWED[0] as string));
	});

	it("leaves out a hidden chat and searches titles without regard to case", async () => {
		chat(A, "Fix the LOGIN page", "/Users/ada/code/app");
		chat(B, "write the docs", "/Users/ada/code/app");
		chat(HIDDEN, "fix the hidden thing", "/Users/ada/code/app");
		store.setChatMeta(HIDDEN, { hiddenAt: Date.now() });
		const all = (await handlerWith().list?.({})) as ListAnswer;
		expect(all.rows.map((row) => row.id)).not.toContain(HIDDEN);
		const found = (await handlerWith().list?.({
			query: "login",
		})) as ListAnswer;
		expect(found.rows.map((row) => row.id)).toEqual([A]);
	});

	it("pages by an opaque cursor and says when there is no more", async () => {
		const ids = Array.from(
			{ length: 5 },
			(_, index) => `00000000-0000-4000-8000-00000000000${index}`,
		);
		for (const id of ids) chat(id, `chat ${id}`, "/Users/ada/code/app");
		const handler = handlerWith();
		const first = (await handler.list?.({ limit: 2 })) as ListAnswer;
		expect(first.rows).toHaveLength(2);
		expect(first.next).toBeTruthy();
		const second = (await handler.list?.({
			limit: 2,
			cursor: first.next,
		})) as ListAnswer;
		const third = (await handler.list?.({
			limit: 2,
			cursor: second.next,
		})) as ListAnswer;
		expect(third.rows).toHaveLength(1);
		expect(third.next).toBeUndefined();
		const seen = [...first.rows, ...second.rows, ...third.rows].map(
			(row) => row.id,
		);
		expect(new Set(seen).size).toBe(5);
	});

	it("treats a cursor that is not one as the start", async () => {
		chat(A, "one", "/Users/ada/code/app");
		const answer = (await handlerWith().list?.({
			cursor: "not-a-cursor",
		})) as ListAnswer;
		expect(answer.rows).toHaveLength(1);
	});
});

describe("the computer's projects (the web lists them as the app does)", () => {
	type ProjectsAnswer = Omit<ListAnswer, "rows"> & {
		rows: (ListAnswer["rows"][number] & {
			projectId?: string;
			role?: string;
		})[];
		projects?: {
			id: string;
			name: string;
			y2: boolean;
			y2ChatId: string;
			folderId: string;
		}[];
	};

	it("names each project with its Super agent and the folder's opaque id, never a path", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		const answer = (await handlerWith().list?.({})) as ProjectsAnswer;
		expect(answer.projects).toEqual([
			{
				id: project.id,
				name: "app",
				y2: true,
				y2ChatId: project.y2ChatId,
				folderId: store.folderId("/Users/ada/code/app"),
			},
		]);
		expect(JSON.stringify(answer)).not.toContain("/Users/ada");
	});

	it("says when the project's first Super agent is archived, so a browser waits for none", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		store.archiveLocalSuperAgent(project.y2ChatId);
		const answer = (await handlerWith().list?.({})) as ProjectsAnswer;
		expect(answer.projects?.[0]).toMatchObject({ y2: true, y2Archived: true });
		expect(answer.rows.some((row) => row.id === project.y2ChatId)).toBe(false);
	});

	it("lists a chat under the project of its folder, as the app's own list does", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		chat(A, "fix the login", "/Users/ada/code/app");
		store.setChatMeta(A, { localOnly: true });
		chat(B, "write the docs", "C:\\Users\\ada\\code\\site");
		const answer = (await handlerWith().list?.({})) as ProjectsAnswer;
		const byId = Object.fromEntries(answer.rows.map((row) => [row.id, row]));
		expect(byId[A]?.projectId).toBe(project.id);
		expect(byId[B]?.projectId).toBeUndefined();
		expect(byId[B]?.group).toBe("site");
	});

	it("lists a project's Super agent as its role, before and after its first message", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		const before = (await handlerWith().list?.({})) as ProjectsAnswer;
		expect(
			before.rows.find((row) => row.id === project.y2ChatId),
		).toMatchObject({ role: "y2", projectId: project.id, title: "app" });
		chat(project.y2ChatId, "what is going on", "/Users/ada/code/app");
		const after = (await handlerWith().list?.({})) as ProjectsAnswer;
		expect(
			after.rows.filter((row) => row.id === project.y2ChatId),
		).toHaveLength(1);
		expect(after.rows.find((row) => row.id === project.y2ChatId)).toMatchObject(
			{ role: "y2", projectId: project.id },
		);
	});

	it("lists each project's Super agent on the first page, however many newer chats there are, and on no other page", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		const ids = Array.from(
			{ length: 5 },
			(_, index) => `00000000-0000-4000-8000-00000000000${index}`,
		);
		for (const id of ids) chat(id, `chat ${id}`, "/Users/ada/code/app");
		const handler = handlerWith();
		const pages: ProjectsAnswer[] = [];
		let cursor: string | undefined;
		do {
			const page = (await handler.list?.({
				limit: 2,
				...(cursor ? { cursor } : {}),
			})) as ProjectsAnswer;
			pages.push(page);
			cursor = page.next;
		} while (cursor && pages.length < 10);
		// It was past the first page (its row is older than every chat), so the
		// web showed the Super agent as "Loading..." for good.
		expect(pages[0]?.rows.map((row) => row.id)).toContain(project.y2ChatId);
		const rest = pages.slice(1).flatMap((page) => page.rows);
		expect(rest.map((row) => row.id)).not.toContain(project.y2ChatId);
		const threads = pages
			.flatMap((page) => page.rows)
			.filter((row) => row.role !== "y2");
		expect(new Set(threads.map((row) => row.id))).toEqual(new Set(ids));
	});

	it("reads a Super agent that has not run yet as an empty chat of this computer", async () => {
		const project = store.addLocalProject("/Users/ada/code/app");
		const handler = handlerWith();
		expect(await handler.has(project.y2ChatId)).toBe(true);
		expect(await handler.page(project.y2ChatId, {})).toMatchObject({
			items: [],
			hasOlderItems: false,
			state: "idle",
		});
		expect(await handler.has("99999999-9999-4999-8999-999999999999")).toBe(
			false,
		);
	});
});

describe("the writes", () => {
	it("hands a send to the computer's own send and passes its answer on", async () => {
		const sent: unknown[] = [];
		const handler = handlerWith({
			send: async (chatId: string, input: unknown) => {
				sent.push({ chatId, input });
				return { ok: true, data: { status: "accepted" } };
			},
		});
		const answer = await handler.send?.(A, {
			messageId: "message-0001",
			message: { v: 1, text: "hi", modelId: "local:x:y" },
		});
		expect(answer).toEqual({ ok: true, data: { status: "accepted" } });
		expect(sent).toHaveLength(1);
	});

	it("resolves a folder id the list gave to the allowed folder, and refuses an id it does not know", async () => {
		const placed: unknown[] = [];
		const handler = handlerWith({
			start: async (input: unknown) => {
				placed.push(input);
				return { ok: true, data: { chatId: A } };
			},
		});
		const folderId = store.folderId(ALLOWED[0] as string);
		const ok = await handler.place?.({
			newChat: { projectId: "project-1", folderId },
		});
		expect(ok).toEqual({ ok: true, data: { chatId: A } });
		expect(placed).toEqual([{ projectId: "project-1", folder: ALLOWED[0] }]);
		const unknown = await handler.place?.({
			newChat: { projectId: "project-1", folderId: "not-a-folder" },
		});
		expect(unknown).toEqual({ ok: false, code: "not-found" });
		expect(placed).toHaveLength(1);
	});

	it("stops a running turn, and says idle when nothing runs", async () => {
		const handler = handlerWith({
			stop: (chatId: string) => chatId === A,
		});
		expect(await handler.stop?.(A)).toEqual({
			ok: true,
			data: { stopped: true },
		});
		expect(await handler.stop?.(B)).toEqual({
			ok: true,
			data: { stopped: false },
		});
	});

	it("stops one command left running, only through the chat it runs in", async () => {
		const command = "claude-0b2f7f52-6f0a-4a0e-9d8e-0f6a5f3b2c11";
		const items = [
			{ kind: "userMessage", id: "u-a", text: "start it" },
			{
				kind: "dynamicToolCall",
				id: "c-a",
				tool: "Bash",
				status: "completed",
				background: {
					id: command,
					label: "npm run dev",
					startedAt: Date.now(),
				},
			},
		] as unknown as SessionItem[];
		chat(B, "another chat", "/Users/ada/code/app");
		store.receiveTurn({
			chatId: A,
			turnId: "t-a",
			epoch: "e1",
			fromId: "u-a",
			items,
			messages: [{ role: "user", content: "start it" }],
			messagesFrom: 0,
		});
		const stopped: string[] = [];
		const handler = handlerWith({
			stop: (id: string) => Boolean(stopped.push(id)),
		});
		expect(await handler.stop?.(B, command)).toMatchObject({
			data: { stopped: false },
		});
		expect(stopped).toEqual([]);
		expect(await handler.stop?.(A, command)).toMatchObject({
			data: { stopped: true },
		});
		expect(stopped).toEqual([command]);
	});

	it("shows what waits in this computer's queue and passes a change on", async () => {
		chat(A, "fix the login", "/Users/ada/code/app");
		store.queuePut({
			chatId: A,
			messageId: "m-1",
			clientTurnId: "ct-1",
			text: "then the tests",
			modelId: "local/anthropic/x",
			queuedAt: 1,
		});
		const waiting = [
			{
				kind: "userMessage",
				id: "m-1",
				text: "then the tests",
				queued: true,
				changeable: true,
			},
		];
		const changes: unknown[] = [];
		const handler = handlerWith({
			changeQueued: (change: { messageId: string }) => {
				changes.push(change);
				store.queueRemove(change.messageId);
				return true;
			},
		});
		expect(await handler.page(A, {})).toMatchObject({ queued: waiting });
		expect(
			await handler.queued?.(A, { act: "remove", messageId: "m-1" }),
		).toEqual({ ok: true, data: { done: true, queued: [] } });
		expect(changes).toEqual([{ chatId: A, act: "remove", messageId: "m-1" }]);
		// A runner that cannot change them does not list them as if it could.
		expect(await handlerWith().page(A, {})).not.toHaveProperty("queued");
	});

	it("answers busy-free refusals as codes, never as text from a chat", async () => {
		const handler = handlerWith({
			send: async () => ({ ok: false, code: "busy" }),
		});
		expect(
			await handler.send?.(A, {
				messageId: "message-0002",
				message: { v: 1, text: "hi", modelId: "local:x:y" },
			}),
		).toEqual({ ok: false, code: "busy" });
	});

	it("serves no write without the computer's callbacks", async () => {
		const bare = storeLiveReadHandler(store);
		expect(bare.list).toBeUndefined();
		expect(bare.send).toBeUndefined();
		expect(bare.stop).toBeUndefined();
		expect(bare.place).toBeUndefined();
	});
});
