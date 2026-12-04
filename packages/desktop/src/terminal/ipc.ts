/**
 * The Terminal tab's calls into the main process. Like every bridge call,
 * each one is answered only for the app's own page (`fromApp`); a page of the
 * built-in browser or any other site never reaches the shell. The page names
 * a folder and a chat id, never a path: the shell starts in the chat's
 * worktree on this computer, worked out here from a folder this computer
 * picked.
 */
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../channels.ts";
import type { TerminalManager } from "./manager.ts";

const CHAT_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One keystroke burst or a paste; a bigger write is a page misbehaving. */
export const MAX_WRITE_CHARS = 1_000_000;

type IpcLike = {
	handle(
		channel: string,
		listener: (event: IpcMainInvokeEvent, value: unknown) => unknown,
	): void;
	on(
		channel: string,
		listener: (event: IpcMainEvent, value: unknown) => void,
	): void;
};

function object(value: unknown): Record<string, unknown> {
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: {};
}

function chatIdOf(value: unknown): string {
	const id = object(value).sessionId;
	if (typeof id !== "string" || !CHAT_ID.test(id))
		throw new Error("Invalid chat.");
	return id;
}

function sizeOf(value: unknown) {
	const { cols, rows } = object(value);
	if (typeof cols !== "number" || typeof rows !== "number")
		throw new Error("Invalid size.");
	return { cols, rows };
}

export function registerTerminalIpc(input: {
	ipc: IpcLike;
	manager: TerminalManager;
	/** Throws unless the event comes from the app's own page. */
	fromApp: (event: IpcMainInvokeEvent | IpcMainEvent) => void;
	/** The chat's worktree on this computer (throws for a folder this computer did not pick). */
	resolveCwd: (folder: unknown, sessionId: unknown) => Promise<string>;
}) {
	const { ipc, manager, fromApp, resolveCwd } = input;
	/** A fire-and-forget call: ignored (not thrown) from any other page. */
	const send = (
		channel: string,
		run: (event: IpcMainEvent, value: unknown) => void,
	) =>
		ipc.on(channel, (event, value) => {
			try {
				fromApp(event);
				run(event, value);
			} catch {
				// Not the app's page, or a malformed call: nothing happens.
			}
		});
	ipc.handle(CHANNELS.terminalOpen, async (event, value) => {
		fromApp(event);
		const sessionId = chatIdOf(value);
		const { cols, rows } = sizeOf(value);
		const cwd = await resolveCwd(object(value).folder, sessionId);
		return manager.open({
			chatId: sessionId,
			cwd,
			cols,
			rows,
			owner: event.sender,
		});
	});
	send(CHANNELS.terminalWrite, (_event, value) => {
		const data = object(value).data;
		if (typeof data !== "string" || data.length > MAX_WRITE_CHARS) return;
		manager.write(chatIdOf(value), data);
	});
	send(CHANNELS.terminalResize, (_event, value) => {
		const { cols, rows } = sizeOf(value);
		manager.resize(chatIdOf(value), cols, rows);
	});
	send(CHANNELS.terminalClose, (_event, value) =>
		manager.close(chatIdOf(value)),
	);
}
