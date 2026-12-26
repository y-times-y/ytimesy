import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ICON_STEP_MS,
	ICON_WAIT_MS,
	showIcon,
	whenChanged,
} from "./tray-icon.ts";

describe("the tray or menu bar icon's start", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());
	const start = (platform: NodeJS.Platform, stopped = () => false) => {
		const done: string[] = [];
		const failed = vi.fn();
		showIcon({
			platform,
			stopped,
			failed,
			create: (empty) => done.push(empty ? "create empty" : "create"),
			picture: () => done.push("picture"),
			menu: () => done.push("menu"),
		});
		return { done, failed };
	};

	it("macOS: not while the app starts, then one step at a time", () => {
		const { done } = start("darwin");
		expect(done).toEqual([]);
		vi.advanceTimersByTime(ICON_WAIT_MS - 1);
		expect(done).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(done).toEqual(["create empty"]);
		vi.advanceTimersByTime(ICON_STEP_MS);
		expect(done).toEqual(["create empty", "picture"]);
		vi.advanceTimersByTime(ICON_STEP_MS);
		expect(done).toEqual(["create empty", "picture", "menu"]);
		vi.advanceTimersByTime(60_000);
		expect(done).toHaveLength(3);
	});

	it("Windows and Linux: at once, as closing the window there depends on it", () => {
		expect(start("win32").done).toEqual(["create", "menu"]);
		expect(start("linux").done).toEqual(["create", "menu"]);
	});

	it("macOS: nothing more once the app quits", () => {
		let quitting = false;
		const { done } = start("darwin", () => quitting);
		vi.advanceTimersByTime(ICON_WAIT_MS);
		quitting = true;
		vi.advanceTimersByTime(60_000);
		expect(done).toEqual(["create empty"]);
	});

	it("says when there can be no icon, and stops there", () => {
		const failed = vi.fn();
		const later = vi.fn();
		for (const platform of ["linux", "darwin"] as const)
			showIcon({
				platform,
				stopped: () => false,
				failed,
				create: () => {
					throw new Error("no tray here");
				},
				picture: later,
				menu: later,
			});
		vi.advanceTimersByTime(60_000);
		expect(failed).toHaveBeenCalledTimes(2);
		expect(later).not.toHaveBeenCalled();
	});
});

describe("the icon's menu", () => {
	it("goes to the system only when it shows something else", () => {
		const set = vi.fn();
		const { show, again } = whenChanged(set);
		const menu = (label: string, checked = false) => [
			{ label, checked, click: () => undefined },
		];
		show(menu("Ready for local chats"));
		show(menu("Ready for local chats"));
		expect(set).toHaveBeenCalledTimes(1);
		show(menu("Running 1 local chat"));
		show(menu("Running 1 local chat", true));
		show(menu("Running 1 local chat", true));
		expect(set).toHaveBeenCalledTimes(3);
		// A tick whose change failed is taken back.
		again();
		show(menu("Running 1 local chat", true));
		expect(set).toHaveBeenCalledTimes(4);
	});
});
