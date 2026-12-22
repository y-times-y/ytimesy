import { beforeEach, describe, expect, it, vi } from "vitest";

const made: FakeWindow[] = [];
let nextId = 1;

type FakeOptions = {
	show: boolean;
	focusable: boolean;
	skipTaskbar: boolean;
	frame: boolean;
	width: number;
	height: number;
	useContentSize: boolean;
	webPreferences: {
		partition: string;
		sandbox: boolean;
		preload: string;
		additionalArguments: string[];
	};
};

class FakeWindow {
	readonly options: FakeOptions;
	readonly calls: string[] = [];
	destroyed = false;
	readonly handlers = new Map<string, () => void>();
	readonly webContents: Record<string, unknown> & { id: number };
	constructor(options: FakeOptions) {
		this.options = options;
		made.push(this);
		const calls = this.calls;
		const id = nextId++;
		this.webContents = {
			id,
			setAudioMuted: () => calls.push("mute"),
			setWindowOpenHandler: () => undefined,
			on: () => undefined,
			once: (event: string, run: (...args: unknown[]) => void) => {
				if (event === "did-finish-load") queueMicrotask(() => run());
			},
			loadURL: (url: string) => {
				calls.push(`load ${url}`);
				return Promise.resolve();
			},
			session: {
				setPermissionRequestHandler: () => undefined,
				setPermissionCheckHandler: () => undefined,
				cookies: {
					set: (cookie: unknown) => {
						calls.push(`cookie ${JSON.stringify(cookie)}`);
						return Promise.resolve();
					},
				},
			},
		};
	}
	once(event: string, run: () => void) {
		this.handlers.set(event, run);
	}
	on(event: string, run: () => void) {
		this.handlers.set(event, run);
	}
	show() {
		this.calls.push("show");
	}
	showInactive() {
		this.calls.push("showInactive");
	}
	focus() {
		this.calls.push("focus");
	}
	hide() {
		this.calls.push("hide");
	}
	isDestroyed() {
		return this.destroyed;
	}
	destroy() {
		this.destroyed = true;
		this.calls.push("destroy");
		this.handlers.get("closed")?.();
	}
}

vi.mock("electron", () => ({ BrowserWindow: FakeWindow }));

const {
	createProbeHost,
	isProbeContents,
	isProbeWindow,
	openProbeWindow,
	probeAddress,
} = await import("./probe-window.ts");

const signedIn = {
	cookies: {
		get: async () => [
			{
				name: "session",
				value: "abc",
				path: "/",
				secure: true,
				httpOnly: true,
			},
		],
	},
} as never;

const open = () =>
	openProbeWindow({
		appOrigin: "https://app.example",
		appVersion: "1.2.3",
		preload: "/app/preload.cjs",
		address: "https://app.example/thread/abc#top",
		size: { width: 1300, height: 900 },
		signedIn,
	});

beforeEach(() => {
	made.length = 0;
});

describe("the hidden probe window", () => {
	it("opens hidden, unfocusable and off the taskbar, with the probe flag and a session of its own", async () => {
		const window = (await open()) as unknown as FakeWindow;
		const { options } = window;
		expect(options.show).toBe(false);
		expect(options.focusable).toBe(false);
		expect(options.skipTaskbar).toBe(true);
		expect(options.frame).toBe(false);
		expect(options.width).toBe(1300);
		expect(options.height).toBe(900);
		expect(options.useContentSize).toBe(true);
		expect(options.webPreferences.partition).toMatch(/^probe-/);
		expect(options.webPreferences.partition).not.toMatch(/^persist:/);
		expect(options.webPreferences.sandbox).toBe(true);
		expect(options.webPreferences.preload).toBe("/app/preload.cjs");
		expect(options.webPreferences.additionalArguments).toContain(
			"--ytimesy-probe",
		);
	});

	it("loads the visible window's page in probe mode, with the sign-in copied and nothing shown or focused", async () => {
		const window = (await open()) as unknown as FakeWindow;
		expect(window.calls).toContain(
			"load https://app.example/thread/abc?probe=1",
		);
		expect(window.calls.some((call) => call.startsWith("cookie"))).toBe(true);
		for (const never of ["show", "showInactive", "focus"])
			expect(window.calls).not.toContain(never);
	});

	it("hides itself again if anything asks to show it", async () => {
		const window = (await open()) as unknown as FakeWindow;
		window.handlers.get("show")?.();
		expect(window.calls).toContain("hide");
	});

	it("is known to the app as a probe, and not after it is closed", async () => {
		const window = (await open()) as unknown as FakeWindow;
		expect(isProbeContents(window.webContents as never)).toBe(true);
		expect(isProbeWindow(window as never)).toBe(true);
		window.destroy();
		expect(isProbeContents(window.webContents as never)).toBe(false);
	});

	it("addresses the page with ?probe=1 and no fragment", () => {
		expect(probeAddress("https://a.example/x?y=1#z")).toBe(
			"https://a.example/x?y=1&probe=1",
		);
	});
});

describe("the probe host", () => {
	const pageOf = () =>
		({
			begin: vi.fn(async () => undefined),
			capture: vi.fn(async () => "jpeg"),
			check: vi.fn(),
			inspect: vi.fn(),
			show: vi.fn(),
			preview: vi.fn(),
		}) as never;

	it("opens one window for a turn, reuses it, and closes it when the turn is released", async () => {
		const opened: FakeWindow[] = [];
		const host = createProbeHost({
			open: async () => {
				const window = (await open()) as unknown as FakeWindow;
				opened.push(window);
				return window as never;
			},
			pageOn: pageOf,
			ready: async () => undefined,
		});
		expect(host.isOpen()).toBe(false);
		await host.page.begin();
		await host.page.capture();
		await host.page.capture();
		expect(opened).toHaveLength(1);
		expect(opened[0]?.destroyed).toBe(false);
		host.page.release?.();
		await new Promise((done) => setTimeout(done, 5));
		expect(opened[0]?.destroyed).toBe(true);
		expect(host.isOpen()).toBe(false);
		for (const never of ["show", "showInactive", "focus"])
			expect(opened[0]?.calls).not.toContain(never);
		await host.page.capture();
		expect(opened).toHaveLength(2);
		host.close();
	});

	it("closes after a quiet while", async () => {
		const opened: FakeWindow[] = [];
		const host = createProbeHost({
			open: async () => {
				const window = (await open()) as unknown as FakeWindow;
				opened.push(window);
				return window as never;
			},
			pageOn: pageOf,
			ready: async () => undefined,
			idleMs: 10,
		});
		await host.page.capture();
		await new Promise((done) => setTimeout(done, 40));
		expect(opened[0]?.destroyed).toBe(true);
	});

	it("says so when the app's window is not open, and opens nothing", async () => {
		const host = createProbeHost({
			open: async () => null,
			pageOn: pageOf,
			ready: async () => undefined,
		});
		await expect(host.page.capture()).rejects.toThrow(/not open/);
		expect(made).toHaveLength(0);
	});

	it("closes the window when its page never gets ready", async () => {
		const host = createProbeHost({
			open: async () => (await open()) as never,
			pageOn: pageOf,
			ready: async () => {
				throw new Error("no folder");
			},
		});
		await expect(host.page.capture()).rejects.toThrow(/no folder/);
		expect(host.isOpen()).toBe(false);
	});
});
