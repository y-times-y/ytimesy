/**
 * The Browser panel's calls into the main process. Like every bridge call,
 * each one is answered only for the app's own page (`fromApp`); a page of the
 * built-in browser never reaches these, and never has the bridge to try.
 */
import {
	BrowserWindow,
	type IpcMainEvent,
	type IpcMainInvokeEvent,
	ipcMain,
} from "electron";
import { CHANNELS } from "../channels.ts";
import type { BrowserController } from "./controller.ts";

const CHAT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function chatIdOf(value: unknown): string {
	const id = (value as { chatId?: unknown } | null)?.chatId;
	if (typeof id !== "string" || !CHAT_ID.test(id))
		throw new Error("Invalid chat.");
	return id;
}

function boundsOf(value: unknown) {
	const bounds = (value as { bounds?: Record<string, unknown> } | null)?.bounds;
	const numbers = ["x", "y", "width", "height"].map((key) => bounds?.[key]);
	if (
		!numbers.every(
			(number) =>
				typeof number === "number" &&
				Number.isFinite(number) &&
				Math.abs(number) < 100_000,
		)
	)
		throw new Error("Invalid bounds.");
	const [x, y, width, height] = numbers as number[];
	return {
		x: x as number,
		y: y as number,
		width: Math.max(0, width as number),
		height: Math.max(0, height as number),
	};
}

export function registerBrowserIpc(input: {
	controller: BrowserController;
	/** Throws unless the event comes from the app's own page. */
	fromApp: (event: IpcMainInvokeEvent | IpcMainEvent) => void;
}) {
	const { controller, fromApp } = input;
	/** A fire-and-forget call: ignored (not thrown) from any other page. */
	const send = (
		channel: string,
		run: (event: IpcMainEvent, value: unknown) => void,
	) =>
		ipcMain.on(channel, (event, value: unknown) => {
			try {
				fromApp(event);
				run(event, value);
			} catch {
				// Not the app's page, or a malformed call: nothing happens.
			}
		});
	send(CHANNELS.browserShow, (event, value) => {
		const window = BrowserWindow.fromWebContents(event.sender);
		if (!window) return;
		controller.show(
			window,
			chatIdOf(value),
			boundsOf(value),
			event.sender.getZoomFactor(),
		);
	});
	send(CHANNELS.browserHide, (_event, value) =>
		controller.hide(chatIdOf(value)),
	);
	send(CHANNELS.browserBack, (_event, value) =>
		controller.back(chatIdOf(value)),
	);
	send(CHANNELS.browserForward, (_event, value) =>
		controller.forward(chatIdOf(value)),
	);
	send(CHANNELS.browserReload, (_event, value) =>
		controller.reload(chatIdOf(value)),
	);
	send(CHANNELS.browserTakeControl, (_event, value) =>
		controller.takeControl(chatIdOf(value)),
	);
	send(CHANNELS.browserHandBack, (_event, value) =>
		controller.handBack(chatIdOf(value)),
	);
	send(CHANNELS.browserClose, (_event, value) =>
		controller.close(chatIdOf(value)),
	);
	send(CHANNELS.browserRefresh, (_event, value) =>
		controller.snapshotState(chatIdOf(value)),
	);
	ipcMain.handle(CHANNELS.browserNavigate, async (event, value: unknown) => {
		fromApp(event);
		const address = (value as { address?: unknown } | null)?.address;
		if (typeof address !== "string") throw new Error("Invalid address.");
		await controller.navigate(chatIdOf(value), address);
	});
	ipcMain.handle(CHANNELS.browserClear, async (event) => {
		fromApp(event);
		await controller.clearData();
	});
}
