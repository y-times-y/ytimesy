import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	views: [] as Array<{
		contents: { destroyed: boolean; closed: number };
		viewDestroyed: boolean;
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
		state = { contents: { destroyed: false, closed: 0 }, viewDestroyed: false };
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
		setVisible() {
			if (this.state.viewDestroyed) throw gone();
		}
		getVisible() {
			if (this.state.viewDestroyed) throw gone();
			return false;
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
		isDestroyed: () => win.destroyed,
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
		vi.advanceTimersByTime(11 * 60_000);
		expect(controller.service.hasPage("bad")).toBe(false);
		expect(controller.service.hasPage("good")).toBe(false);
		expect(world.views[1].contents.closed).toBe(1);
		controller.closeAll();
	});
});
