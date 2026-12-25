import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	views: [] as Array<{
		contents: { destroyed: boolean; closed: number };
		viewDestroyed: boolean;
		visible: boolean;
	}>,
	windowOf: null as null | {
		destroyed: boolean;
		removed: number;
		contentView: {
			removeChildView: (v: unknown) => void;
			addChildView: (v: unknown) => void;
		};
		isDestroyed: () => boolean;
	},
}));

vi.mock("electron", () => {
	const gone = () => new Error("Object has been destroyed");
	class WebContentsView {
		state = {
			contents: { destroyed: false, closed: 0 },
			viewDestroyed: false,
			visible: true,
		};
		webContents: Record<string, unknown>;
		constructor() {
			const state = this.state;
			world.views.push(state);
			this.webContents = {
				isDestroyed: () => state.contents.destroyed,
				close: () => {
					if (state.contents.destroyed) throw gone();
					state.contents.closed++;
				},
				on: () => undefined,
				setWindowOpenHandler: () => undefined,
				getURL: () => "",
				getTitle: () => "",
				isLoading: () => false,
				navigationHistory: {
					canGoBack: () => false,
					canGoForward: () => false,
				},
				debugger: {
					attach: () => undefined,
					on: () => undefined,
					detach: () => {
						if (state.contents.destroyed) throw gone();
					},
				},
			};
		}
		setBackgroundColor() {}
		setBounds() {
			if (this.state.viewDestroyed) throw gone();
		}
		setVisible(visible: boolean) {
			if (this.state.viewDestroyed) throw gone();
			this.state.visible = visible;
		}
		getVisible() {
			if (this.state.viewDestroyed) throw gone();
			return this.state.visible;
		}
	}
	return {
		WebContentsView,
		BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
		dialog: {},
		session: {
			fromPartition: () => ({
				setPermissionRequestHandler() {},
				setPermissionCheckHandler() {},
				setDevicePermissionHandler() {},
				on() {},
				webRequest: { onBeforeRequest() {} },
			}),
		},
	};
});

import { createBrowserController } from "./controller.ts";

function fakeWindow() {
	const win = {
		destroyed: false,
		removed: 0,
		minimized: false,
		isDestroyed: () => win.destroyed,
		isMinimized: () => win.minimized,
		contentView: {
			addChildView: () => undefined,
			removeChildView: () => {
				if (win.destroyed) throw new Error("Object has been destroyed");
				win.removed++;
			},
		},
	};
	return win;
}

function setup() {
	const controller = createBrowserController({
		appOrigin: "https://app.test",
		push: () => undefined,
	});
	return controller;
}

function openShown(controller: ReturnType<typeof setup>, id: string) {
	const win = fakeWindow();
	controller.show(win as never, id, { x: 0, y: 0, width: 100, height: 100 }, 1);
	return win;
}

beforeEach(() => {
	world.views.length = 0;
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("browser page teardown", () => {
	it("closes a page whose window is already destroyed", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		win.destroyed = true;
		expect(() => controller.service.closePage("a")).not.toThrow();
		expect(controller.service.hasPage("a")).toBe(false);
		controller.closeAll();
	});

	it("closes a page whose view is already destroyed", () => {
		const controller = setup();
		openShown(controller, "a");
		world.views[0].contents.destroyed = true;
		world.views[0].viewDestroyed = true;
		expect(() => controller.service.closePage("a")).not.toThrow();
		expect(controller.service.hasPage("a")).toBe(false);
		controller.closeAll();
	});

	it("destroying twice is harmless", () => {
		const controller = setup();
		openShown(controller, "a");
		const page = controller.service.page("a") as unknown as { destroy(): void };
		page.destroy();
		expect(() => page.destroy()).not.toThrow();
		controller.closeAll();
	});

	it("the idle reaper keeps going past a chat whose page cannot be closed", () => {
		const controller = setup();
		const bad = openShown(controller, "bad");
		bad.destroyed = true;
		world.views[0].viewDestroyed = true;
		openShown(controller, "good");
		controller.hide("good");
		vi.advanceTimersByTime(11 * 60_000);
		expect(controller.service.hasPage("bad")).toBe(false);
		expect(controller.service.hasPage("good")).toBe(false);
		expect(world.views[1].contents.closed).toBe(1);
		controller.closeAll();
	});
});

describe("the browser's page over the window", () => {
	const bounds = { x: 0, y: 0, width: 100, height: 100 };
	const visible = () => world.views.map((view) => view.visible);

	it("is one at a time in a window: showing a chat's page hides the others", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		controller.show(win as never, "b", bounds, 1);
		expect(visible()).toEqual([false, true]);
		controller.show(win as never, "a", bounds, 1);
		expect(visible()).toEqual([true, false]);
		controller.closeAll();
	});

	it("leaves another window's page alone", () => {
		const controller = setup();
		openShown(controller, "a");
		openShown(controller, "b");
		expect(visible()).toEqual([true, true]);
		controller.closeAll();
	});

	it("goes when its window's own page loads again or crashes, past a view already destroyed", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		controller.show(win as never, "b", bounds, 1);
		openShown(controller, "elsewhere");
		world.views[0].viewDestroyed = true;
		expect(() => controller.hideIn(win as never)).not.toThrow();
		expect(visible()).toEqual([false, false, true]);
		// The page itself is kept: its chat shows it again.
		controller.show(win as never, "b", bounds, 1);
		expect(visible()[1]).toBe(true);
		controller.closeAll();
	});
});

describe("a browser page in a minimized window", () => {
	it("is not drawn, and is back when the window is", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		win.minimized = true;
		controller.windowSeen(win as never, false);
		expect(world.views[0]?.visible).toBe(false);
		win.minimized = false;
		controller.windowSeen(win as never, true);
		expect(world.views[0]?.visible).toBe(true);
	});

	it("does not come back when its panel closed meanwhile, and waits when it opened meanwhile", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		win.minimized = true;
		controller.windowSeen(win as never, false);
		controller.show(
			win as never,
			"b",
			{ x: 0, y: 0, width: 100, height: 100 },
			1,
		);
		expect(world.views.map((view) => view.visible)).toEqual([false, false]);
		win.minimized = false;
		controller.windowSeen(win as never, true);
		expect(world.views.map((view) => view.visible)).toEqual([false, true]);
	});

	it("leaves other windows' pages alone", () => {
		const controller = setup();
		openShown(controller, "a");
		const other = openShown(controller, "b");
		other.minimized = true;
		controller.windowSeen(other as never, false);
		expect(world.views.map((view) => view.visible)).toEqual([true, false]);
	});

	it("still counts as open: the page is not closed as idle", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		win.minimized = true;
		controller.windowSeen(win as never, false);
		vi.advanceTimersByTime(30 * 60_000);
		expect(world.views[0]?.contents.closed).toBe(0);
	});

	it("stays drawn when the window is only covered or on another desktop: word that it is back comes after the window is, and the panel would be empty until then", () => {
		const controller = setup();
		const win = openShown(controller, "a");
		controller.windowSeen(win as never, false);
		expect(world.views[0]?.visible).toBe(true);
		controller.show(
			win as never,
			"b",
			{ x: 0, y: 0, width: 100, height: 100 },
			1,
		);
		expect(world.views.map((view) => view.visible)).toEqual([false, true]);
	});
});
