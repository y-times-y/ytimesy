/**
 * The tray (Windows, Linux) or menu bar (macOS) icon's menu: whether this
 * computer is running local chats, open the window, the app's own settings,
 * and Quit. Built from plain facts so it is tested without Electron.
 */
import type { MenuItemConstructorOptions } from "electron";
import type { LocalChatsState } from "../../../src/domain/desktop-bridge.ts";

/** One line about local chats on this computer, for the tray and its tooltip. */
export function localChatsStatus(local: LocalChatsState | null) {
	if (!local?.paired) return "Local chats are off";
	if (local.runner === "refused") return "Local chats are paused";
	if (local.runner !== "running") return "Local chats are starting…";
	return local.running > 0
		? `Running ${local.running} local chat${local.running === 1 ? "" : "s"}`
		: "Ready for local chats";
}

export type TrayFacts = {
	readonly local: LocalChatsState | null;
	readonly launchAtLogin: boolean;
	readonly keepRunningInTray: boolean;
	readonly platform: NodeJS.Platform;
	/** The update menu item's label (updates.ts), when updates run here. */
	readonly updateLabel: string | null;
};

export type TrayActions = {
	readonly open: () => void;
	readonly openComputerSettings: () => void;
	readonly setLaunchAtLogin: (enabled: boolean) => void;
	readonly setKeepRunningInTray: (enabled: boolean) => void;
	readonly update: () => void;
	readonly quit: () => void;
};

export function trayMenuTemplate(
	facts: TrayFacts,
	actions: TrayActions,
): MenuItemConstructorOptions[] {
	return [
		{ label: "Open ytimesy", click: actions.open },
		{ type: "separator" },
		{ label: localChatsStatus(facts.local), enabled: false },
		{ label: "This Computer…", click: actions.openComputerSettings },
		{ type: "separator" },
		{
			label: "Launch at Login",
			type: "checkbox",
			checked: facts.launchAtLogin,
			click: (item) => actions.setLaunchAtLogin(item.checked),
		},
		// A Mac app stays in the Dock and the menu bar when its window closes.
		...(facts.platform === "darwin"
			? []
			: [
					{
						label: "Keep Running When the Window Is Closed",
						type: "checkbox" as const,
						checked: facts.keepRunningInTray,
						click: (item: { checked: boolean }) =>
							actions.setKeepRunningInTray(item.checked),
					},
				]),
		...(facts.updateLabel
			? [{ label: facts.updateLabel, click: actions.update }]
			: []),
		{ type: "separator" },
		{ label: "Quit ytimesy", click: actions.quit },
	];
}

/** Text for the quit question when local chats are running (null: just quit). */
export function quitQuestion(local: LocalChatsState | null) {
	if (!local || local.running === 0) return null;
	const chats =
		local.running === 1
			? "A local chat is"
			: `${local.running} local chats are`;
	return {
		message: `${chats} running on this computer`,
		detail:
			"If you quit now, it pauses and continues the next time ytimesy is open on this computer. Its work so far stays in its folder.",
	};
}
