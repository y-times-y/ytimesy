import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { watchWindowSeen } from "./window-seen.ts";

class FakeWindow extends EventEmitter {
	minimized = false;
	webContents = new EventEmitter();
	isMinimized = () => this.minimized;
}

function watched(startSeen = true) {
	const window = new FakeWindow();
	const told: boolean[] = [];
	const seen = watchWindowSeen(window as never, startSeen, (now) =>
		told.push(now),
	);
	return { window, told, seen };
}

it("counts as seen until the system says otherwise", () => {
	const { told, seen, window } = watched();
	expect(seen()).toBe(true);
	window.webContents.emit("dom-ready");
	expect(told).toEqual([true]);
});

it("tells once when the window is covered or hidden, and once when it is back", () => {
	const { window, told } = watched();
	window.emit("hide");
	window.emit("hide");
	window.emit("show");
	window.emit("show");
	expect(told).toEqual([false, true]);
});

it("stays unseen while minimized, whatever order the events come in", () => {
	const { window, told, seen } = watched();
	window.minimized = true;
	window.emit("minimize");
	window.emit("hide");
	expect(told).toEqual([false]);
	window.emit("show");
	expect(seen()).toBe(false);
	window.minimized = false;
	window.emit("restore");
	expect(told).toEqual([false, true]);
});

it("is seen again on restore, show or focus, even if another event was missed", () => {
	for (const back of ["restore", "show", "focus"]) {
		const { window, seen } = watched();
		window.emit("hide");
		window.emit("minimize");
		window.emit(back);
		expect(seen(), back).toBe(true);
	}
});

it("tells every page that loads, so a reload while covered stays still", () => {
	const { window, told } = watched();
	window.emit("hide");
	window.webContents.emit("dom-ready");
	expect(told).toEqual([false, false]);
});

it("a window that starts hidden is unseen until it is shown", () => {
	const { window, told, seen } = watched(false);
	expect(seen()).toBe(false);
	window.emit("show");
	expect(told).toEqual([true]);
});
