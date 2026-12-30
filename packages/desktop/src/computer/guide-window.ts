/**
 * The window of the permission panel (permission-guide.ts): it floats over
 * System Settings and never comes to the front itself, so a press on it does
 * not push Settings behind the app while the person drags.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import {
	app,
	BrowserWindow,
	type IpcMainEvent,
	ipcMain,
	nativeImage,
	screen,
} from "electron";
import { CHANNELS } from "../channels.ts";
import type { PermissionPane } from "./controller.ts";
import {
	type Box,
	type GuideStep,
	type GuideView,
	parseSettingsWindow,
	SETTINGS_WINDOW_SCRIPT,
} from "./permission-guide.ts";

const guides = new WeakSet<BrowserWindow>();
export const isGuideWindow = (window: BrowserWindow) => guides.has(window);

export function settingsWindow(): Promise<Box | null> {
	return new Promise((resolve) => {
		execFile(
			"/usr/bin/osascript",
			["-l", "JavaScript", "-e", SETTINGS_WINDOW_SCRIPT],
			{ timeout: 3_000 },
			(error, stdout) => resolve(error ? null : parseSettingsWindow(stdout)),
		);
	});
}

export const guideWorkArea = (near: Box): Box =>
	screen.getDisplayMatching(near).workArea;

export function openGuideWindow(input: {
	readonly size: { readonly width: number; readonly height: number };
	/** The helper app the tile stands for. */
	readonly helperApp: string;
	readonly onClose: () => void;
}): GuideView {
	const window = new BrowserWindow({
		...input.size,
		type: "panel",
		show: false,
		frame: false,
		resizable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		acceptFirstMouse: true,
		transparent: true,
		backgroundColor: "#00000000",
		title: "Allow ytimesy Computer Tools",
		webPreferences: {
			preload: path.join(__dirname, "guide-preload.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			backgroundThrottling: false,
		},
	});
	guides.add(window);
	window.setAlwaysOnTop(true, "floating");
	window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
	const ours = (event: IpcMainEvent) =>
		!window.isDestroyed() && event.sender === window.webContents;
	const drag = (event: IpcMainEvent) => {
		if (!ours(event)) return;
		// The file is fixed here; the page only says that a drag began.
		event.sender.startDrag({ file: input.helperApp, icon: dragIcon() });
	};
	const close = (event: IpcMainEvent) => {
		if (ours(event)) input.onClose();
	};
	ipcMain.on(CHANNELS.guideDrag, drag);
	ipcMain.on(CHANNELS.guideClose, close);
	window.once("closed", () => {
		ipcMain.off(CHANNELS.guideDrag, drag);
		ipcMain.off(CHANNELS.guideClose, close);
	});
	let last: { pane: PermissionPane; step: GuideStep } | null = null;
	let loaded = false;
	const tell = () => {
		if (last && loaded && !window.isDestroyed())
			window.webContents.send(CHANNELS.guideSay, last);
	};
	void window.loadFile(path.join(__dirname, "permission-guide.html")).then(
		() => {
			loaded = true;
			tell();
		},
		() => undefined,
	);
	return {
		place(box) {
			if (!window.isDestroyed()) window.setBounds({ ...box });
		},
		show() {
			if (!window.isDestroyed() && loaded && !window.isVisible())
				window.showInactive();
		},
		hide() {
			if (!window.isDestroyed()) window.hide();
		},
		say(pane, step) {
			last = { pane, step };
			tell();
		},
		close() {
			if (!window.isDestroyed()) window.destroy();
		},
	};
}

function dragIcon() {
	return nativeImage
		.createFromPath(path.join(app.getAppPath(), "dist", "tray.png"))
		.resize({ width: 48, height: 48 });
}
