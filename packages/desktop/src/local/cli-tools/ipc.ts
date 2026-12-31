import type { IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../../channels.ts";
import type { CliToolsManager } from "./manager.ts";

/**
 * The page's calls about the command line tools: read, look again, update,
 * and whether Claude Code updates by itself.
 * Each is answered only for the app's own page (`fromApp` throws for any
 * other sender, the built-in browser included), and the update takes only a
 * tool's id: the command is the app's own allow-list (update.ts).
 */
export function registerCliToolsIpc(input: {
	ipc: {
		handle: (
			channel: string,
			listener: (event: IpcMainInvokeEvent, value: unknown) => unknown,
		) => void;
	};
	fromApp: (event: IpcMainInvokeEvent) => void;
	manager: CliToolsManager;
	/** Whether Claude Code updates by itself (auto-update.ts). */
	setAutoUpdate: (on: boolean) => void;
}) {
	const { ipc, fromApp, manager } = input;
	ipc.handle(CHANNELS.localCliToolsStatus, (event) => {
		fromApp(event);
		return manager.status();
	});
	ipc.handle(CHANNELS.localCliToolsRefresh, (event) => {
		fromApp(event);
		return manager.refresh();
	});
	ipc.handle(CHANNELS.localCliToolsUpdate, (event, value) => {
		fromApp(event);
		return manager.update(value);
	});
	ipc.handle(CHANNELS.localCliToolsAutoUpdate, (event, value) => {
		fromApp(event);
		if (typeof value !== "boolean") throw new Error("On or off.");
		input.setAutoUpdate(value);
		return manager.status();
	});
}
