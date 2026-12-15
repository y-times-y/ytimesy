/**
 * The Settings section's and the chat banner's calls into the main process
 * for computer use. Like every bridge call, each one is answered only for the
 * app's own page (`fromApp`); a page of the built-in browser never reaches
 * these. The switch can only be turned ON from here, by the person's click in
 * the app's own page; the agent has no way to call this.
 */
import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from "electron";
import { CHANNELS } from "../channels.ts";
import type { ComputerController } from "./controller.ts";

const CHAT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function chatIdOf(value: unknown): string {
	const id = (value as { chatId?: unknown } | null)?.chatId;
	if (typeof id !== "string" || !CHAT_ID.test(id))
		throw new Error("Invalid chat.");
	return id;
}

export function registerComputerIpc(input: {
	controller: ComputerController;
	/** Throws unless the event comes from the app's own page. */
	fromApp: (event: IpcMainInvokeEvent | IpcMainEvent) => void;
}) {
	const { controller, fromApp } = input;
	ipcMain.handle(CHANNELS.computerStatus, (event) => {
		fromApp(event);
		return controller.status();
	});
	ipcMain.handle(CHANNELS.computerRefresh, async (event) => {
		fromApp(event);
		return controller.refreshPermissions();
	});
	ipcMain.handle(CHANNELS.computerSetEnabled, async (event, value: unknown) => {
		fromApp(event);
		const enabled = (value as { enabled?: unknown } | null)?.enabled;
		if (typeof enabled !== "boolean") throw new Error("Invalid choice.");
		return controller.setEnabled(enabled);
	});
	ipcMain.handle(CHANNELS.computerAudit, (event) => {
		fromApp(event);
		return controller.audit();
	});
	ipcMain.handle(CHANNELS.computerClearAudit, (event) => {
		fromApp(event);
		controller.clearAudit();
	});
	ipcMain.handle(CHANNELS.computerAlways, (event) => {
		fromApp(event);
		return controller.alwaysAllowed();
	});
	ipcMain.handle(CHANNELS.computerRemoveAlways, (event, value: unknown) => {
		fromApp(event);
		const app = (value as { app?: unknown } | null)?.app;
		if (typeof app !== "string" || app.length === 0 || app.length > 200)
			throw new Error("Invalid app.");
		controller.removeAlwaysAllowed(app);
		return controller.alwaysAllowed();
	});
	ipcMain.on(CHANNELS.computerOpenPane, (event, value: unknown) => {
		try {
			fromApp(event);
			const pane = (value as { pane?: unknown } | null)?.pane;
			if (pane === "accessibility" || pane === "screen")
				controller.openPermissionPane(pane);
		} catch {
			// Not the app's page: nothing happens.
		}
	});
	ipcMain.handle(CHANNELS.computerBanner, (event, value: unknown) => {
		fromApp(event);
		return controller.banner(chatIdOf(value));
	});
	ipcMain.on(CHANNELS.computerStop, (event, value: unknown) => {
		try {
			fromApp(event);
			controller.stop(chatIdOf(value));
		} catch {
			// Not the app's page, or a malformed call: nothing happens.
		}
	});
	ipcMain.on(CHANNELS.computerHandBack, (event, value: unknown) => {
		try {
			fromApp(event);
			controller.handBack(chatIdOf(value));
		} catch {
			// Not the app's page, or a malformed call: nothing happens.
		}
	});
}
