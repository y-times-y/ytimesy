import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A window as Electron behaves while it is destroyed: its page's pending
 * scripts are rejected from inside the destructor, where `isDestroyed()` still
 * answers false and a native call on the page ends the whole app (a
 * segmentation fault on macOS, 2026-12-21). `crashes` counts such calls.
 */
class FakeWindow {
	readonly crashes: string[] = [];
	readonly pictures: string[] = [];
	private readonly handlers = new Map<string, (() => void)[]>();
	private tearingDown = false;
	private width = 1200;
	private pending: ((error: Error) => void)[] = [];
	/** Scripts the page never answers: the ones whose source has this. */
	hold = "requestAnimationFrame";
	private native(name: string) {
		if (this.tearingDown) this.crashes.push(name);
	}
	readonly webContents = {
		id: 1,
		isDestroyed: () => false,
		setAudioMuted: () => undefined,
		setWindowOpenHandler: () => undefined,
		on: () => undefined,
		once: (event: string, run: () => void) => {
			if (event === "did-finish-load") queueMicrotask(run);
		},
		loadURL: async () => undefined,
		session: {
			setPermissionRequestHandler: () => undefined,
			setPermissionCheckHandler: () => undefined,
			cookies: { set: async () => undefined },
		},
		invalidate: () => this.native("invalidate"),
		executeJavaScript: (source: string) => {
			this.native("executeJavaScript");
			if (!source.includes(this.hold)) return Promise.resolve(true);
			return new Promise((_, reject) => this.pending.push(reject));
		},
		capturePage: async () => {
			this.native("capturePage");
			this.pictures.push("picture");
			return {
				isEmpty: () => false,
				getSize: () => ({ width: 100, height: 100 }),
				toJPEG: () => Buffer.from("jpeg"),
			};
		},
	};
	once(event: string, run: () => void) {
		this.on(event, run);
	}
	on(event: string, run: () => void) {
		this.handlers.set(event, [...(this.handlers.get(event) ?? []), run]);
	}
	hide() {}
	isDestroyed() {
		return false;
	}
	getContentSize() {
		return [this.width, 800];
	}
	setContentSize(width: number) {
		this.native("setContentSize");
		this.width = width;
	}
	get waiting() {
		return this.pending.length;
	}
	/** What `window.destroy()` does: no "close" event, the page torn down at once. */
	destroy() {
		this.tearingDown = true;
		for (const reject of this.pending.splice(0))
			reject(new Error("The page is gone."));
	}
	/** What the app quitting does: "close" first. */
	close() {
		for (const run of this.handlers.get("close") ?? []) run();
		this.destroy();
	}
}

const made: FakeWindow[] = [];
vi.mock("electron", () => ({
	BrowserWindow: class extends FakeWindow {
		constructor() {
			super();
			made.push(this);
		}
	},
}));

const { createProbeHost, openProbeWindow } = await import("./probe-window.ts");
const { electronSelfCheckPage } = await import("./self-check-page.ts");

const host = () =>
	createProbeHost({
		open: () =>
			openProbeWindow({
				appOrigin: "https://app.example",
				appVersion: "1.2.3",
				preload: "/app/preload.cjs",
				address: "https://app.example/",
				size: { width: 1200, height: 800 },
				signedIn: { cookies: { get: async () => [] } } as never,
			}),
		pageOn: (window) => electronSelfCheckPage(window, () => 1),
		ready: async () => undefined,
	});
const later = () => new Promise((done) => setTimeout(done, 20));

beforeEach(() => {
	made.length = 0;
});

describe("the hidden window closing under a check", () => {
	it("a picture still being taken when the turn ends asks nothing more of the page", async () => {
		const probe = host();
		const picture = probe.page.capture();
		await vi.waitFor(() => expect(made[0]?.waiting).toBe(1));
		probe.page.release?.();
		expect(await picture).toBeNull();
		await later();
		expect(made[0]?.crashes).toEqual([]);
		expect(made[0]?.pictures).toEqual([]);
	});

	it("nor when the app quits", async () => {
		const probe = host();
		const picture = probe.page.capture();
		await vi.waitFor(() => expect(made[0]?.waiting).toBe(1));
		made[0]?.close();
		expect(await picture).toBeNull();
		await later();
		expect(made[0]?.crashes).toEqual([]);
	});

	it("a narrow check and a narrow look stop too", async () => {
		const work: ((
			page: ReturnType<typeof host>["page"],
		) => Promise<unknown>)[] = [
			(page) => page.check({} as never, { narrow: true }),
			(page) => page.show("narrow"),
		];
		for (const run of work) {
			made.length = 0;
			const probe = host();
			const done = run(probe.page).catch(() => "stopped");
			await vi.waitFor(() => expect(made[0]?.waiting).toBe(1));
			probe.page.release?.();
			expect(await done).toBe("stopped");
			await later();
			expect(made[0]?.crashes).toEqual([]);
		}
	});

	it("a picture taken while the window stays open is still taken", async () => {
		const probe = host();
		await probe.page.begin();
		if (made[0]) made[0].hold = "nothing is held";
		expect(await probe.page.capture()).toBe(
			Buffer.from("jpeg").toString("base64"),
		);
		probe.close();
	});
});
