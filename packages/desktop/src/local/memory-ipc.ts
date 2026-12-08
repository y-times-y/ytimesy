import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { IpcMainInvokeEvent } from "electron";
import { commitEdit } from "../../../../src/domain/memory-core/core.ts";
import {
	applyMemoryEdit,
	MEMORY_EDIT_TEXT_MAX,
	type MemoryEdit,
} from "../../../../src/domain/memory-edit.ts";
import { withoutMemoryLine } from "../../../../src/domain/memory-marker.ts";
import { memoryPath, memoryToday } from "../../../../src/domain/memory-repo.ts";
import {
	localMemoryEnabled,
	localMemoryStore,
	saveLocalMemoryEnabled,
} from "../../../../src/server/jobs/device-memory.ts";
import { CHANNELS } from "../channels.ts";

/** Where memory for chats on this computer lives: plain Markdown under the app's data folder. */
export function localMemoryDirectory(userData: string) {
	return path.join(userData, "memory");
}

const object = (value: unknown) =>
	(value && typeof value === "object" ? value : {}) as Record<string, unknown>;

/** A Memory-page edit as the page sends it; anything else is refused with a short line. */
function parseEdit(value: unknown): MemoryEdit | null {
	const input = object(value);
	const text = (field: unknown) =>
		typeof field === "string" && field.length <= MEMORY_EDIT_TEXT_MAX * 2
			? field
			: null;
	const ref = (field: unknown) => {
		const r = object(field);
		return typeof r.path === "string" &&
			typeof r.line === "number" &&
			typeof r.text === "string"
			? { path: r.path, line: r.line, text: r.text }
			: null;
	};
	const project = (field: unknown) =>
		field === null || typeof field === "string" ? field : undefined;
	if (input.op === "add") {
		const t = text(input.text);
		const p = project(input.project);
		return t !== null && p !== undefined && typeof input.always === "boolean"
			? {
					op: "add",
					text: t,
					project: p,
					always: input.always,
					topic: typeof input.topic === "string" ? input.topic : null,
				}
			: null;
	}
	if (input.op === "update") {
		const r = ref(input.ref);
		return r
			? {
					op: "update",
					ref: r,
					...(typeof input.text === "string" ? { text: input.text } : {}),
					...(project(input.project) !== undefined
						? { project: project(input.project) }
						: {}),
					...(typeof input.always === "boolean"
						? { always: input.always }
						: {}),
				}
			: null;
	}
	if (input.op === "delete") {
		const r = ref(input.ref);
		return r ? { op: "delete", ref: r } : null;
	}
	return null;
}

/**
 * The Memory page's and Settings' calls for the notes of chats on this
 * computer: read, edit, history, undo, clear and the on/off switch. Each is
 * answered only for the app's own page (`fromApp` throws for any other
 * sender). The page names notes (a path under memory, a line); the folder is
 * the app's own and never leaves this computer.
 */
export function registerMemoryIpc(input: {
	ipc: {
		handle: (
			channel: string,
			listener: (event: IpcMainInvokeEvent, value: unknown) => unknown,
		) => void;
	};
	fromApp: (event: IpcMainInvokeEvent) => void;
	directory: string;
}) {
	const { ipc, fromApp, directory } = input;
	const store = () => localMemoryStore(directory);
	ipc.handle(CHANNELS.localMemoryRead, async (event) => {
		fromApp(event);
		const snapshot = await store().snapshot();
		return {
			enabled: localMemoryEnabled(directory),
			files: Object.entries(snapshot.files)
				.map(([name, content]) => ({ path: name, content }))
				.sort((a, b) => a.path.localeCompare(b.path)),
		};
	});
	ipc.handle(CHANNELS.localMemoryEdit, async (event, value) => {
		fromApp(event);
		const edit = parseEdit(value);
		if (!edit) return { ok: false, error: "That edit was not understood." };
		return commitEdit(store(), (files) =>
			applyMemoryEdit(files, edit, memoryToday()),
		);
	});
	ipc.handle(CHANNELS.localMemoryHistory, async (event, value) => {
		fromApp(event);
		const name = memoryPath(String(object(value).path ?? ""));
		if (!name) throw new Error("Invalid memory path.");
		return (await store().history(name, 20)).map((commit) => ({
			hash: commit.hash,
			message: commit.message,
			committedAt: commit.committedAt,
			patch: createTwoFilesPatch(
				name,
				name,
				commit.before ?? "",
				commit.after ?? "",
				"",
				"",
				{ context: 2 },
			)
				.split("\n")
				.slice(4)
				.join("\n"),
		}));
	});
	ipc.handle(CHANNELS.localMemoryUndo, async (event, value) => {
		fromApp(event);
		const { path: file, text } = object(value);
		const name = memoryPath(String(file ?? ""));
		if (!name || typeof text !== "string")
			throw new Error("Invalid memory path.");
		const snapshot = await store().snapshot();
		const change = withoutMemoryLine(snapshot.files, { path: name, text });
		if (!change) return { removed: false };
		const outcome = await store().commit(snapshot, [change], "Undo memory");
		return { removed: outcome.ok };
	});
	ipc.handle(CHANNELS.localMemoryClear, async (event) => {
		fromApp(event);
		const enabled = localMemoryEnabled(directory);
		await store().clear();
		saveLocalMemoryEnabled(directory, enabled);
	});
	ipc.handle(CHANNELS.localMemorySetEnabled, (event, value) => {
		fromApp(event);
		saveLocalMemoryEnabled(directory, object(value).enabled !== false);
	});
}
