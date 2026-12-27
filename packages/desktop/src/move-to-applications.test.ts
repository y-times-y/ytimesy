import { expect, it, vi } from "vitest";
import {
	bundleOf,
	cannotReplaceItself,
	isNewer,
	offerMove,
} from "./move-to-applications.ts";

const DMG = "/Volumes/ytimesy/ytimesy.app";
const TRANSLOCATED =
	"/private/var/folders/x1/T/AppTranslocation/9A7B/d/ytimesy.app";

const readOnly = () => {
	throw Object.assign(new Error("read-only"), { code: "EROFS" });
};
const setup = (change: Partial<Parameters<typeof offerMove>[0]> = {}) => {
	const input = {
		platform: "darwin" as NodeJS.Platform,
		packaged: true,
		exe: `${DMG}/Contents/MacOS/ytimesy`,
		version: "0.2.0-beta.13",
		quiet: false,
		declined: null as string | null,
		decline: vi.fn(),
		access: readOnly as (folder: string) => void,
		installedVersion: vi.fn(async (): Promise<string | null> => null),
		ask: vi.fn(async () => true),
		move: vi.fn(() => true),
		openInstalled: vi.fn(),
		failed: vi.fn(async () => {}),
		...change,
	};
	return { input, run: () => offerMove(input) };
};

it.skipIf(process.platform === "win32")(
	"finds the app's bundle from its program",
	() => {
		expect(bundleOf(`${DMG}/Contents/MacOS/ytimesy`)).toBe(DMG);
	},
);

it("knows the places an update cannot replace the app in", () => {
	// Opened from the download window.
	expect(cannotReplaceItself(DMG, readOnly)).toBe(true);
	// Opened from Downloads: macOS runs a read-only copy from elsewhere.
	expect(cannotReplaceItself(TRANSLOCATED, () => {})).toBe(true);
	expect(cannotReplaceItself("/Applications/ytimesy.app", () => {})).toBe(
		false,
	);
	// An external disk that can be written is fine.
	expect(cannotReplaceItself("/Volumes/Work/ytimesy.app", () => {})).toBe(
		false,
	);
	// Applications owned by an administrator: the updater asks for a password.
	expect(
		cannotReplaceItself("/Applications/ytimesy.app", () => {
			throw Object.assign(new Error("denied"), { code: "EACCES" });
		}),
	).toBe(false);
});

it("asks, then moves the app; the new copy opens by itself", async () => {
	const { input, run } = setup();
	expect(await run()).toBe("leaving");
	expect(input.ask).toHaveBeenCalledTimes(1);
	expect(input.move).toHaveBeenCalledTimes(1);
	expect(input.decline).not.toHaveBeenCalled();
});

it("does nothing from Applications, off a Mac, in development or when started hidden", async () => {
	for (const change of [
		{
			exe: "/Applications/ytimesy.app/Contents/MacOS/ytimesy",
			access: () => {},
		},
		{ platform: "linux" as const },
		{ packaged: false },
		{ quiet: true },
	]) {
		const { input, run } = setup(change);
		expect(await run()).toBe("stay");
		expect(input.ask).not.toHaveBeenCalled();
		expect(input.move).not.toHaveBeenCalled();
	}
});

it("Not Now is kept for this version; the next version asks again", async () => {
	const first = setup({ ask: vi.fn(async () => false) });
	expect(await first.run()).toBe("stay");
	expect(first.input.decline).toHaveBeenCalledWith("0.2.0-beta.13");
	expect(first.input.move).not.toHaveBeenCalled();

	const again = setup({ declined: "0.2.0-beta.13" });
	expect(await again.run()).toBe("stay");
	expect(again.input.ask).not.toHaveBeenCalled();

	const next = setup({ declined: "0.2.0-beta.12" });
	expect(await next.run()).toBe("leaving");
});

it("opens the installed app when it is the same or newer, and never replaces it with an older one", async () => {
	for (const installed of ["0.2.0-beta.13", "0.2.0-beta.14", "0.2.0"]) {
		const { input, run } = setup({ installedVersion: async () => installed });
		expect(await run()).toBe("leaving");
		expect(input.openInstalled).toHaveBeenCalledTimes(1);
		expect(input.ask).not.toHaveBeenCalled();
		expect(input.move).not.toHaveBeenCalled();
	}
	const older = setup({ installedVersion: async () => "0.2.0-beta.9" });
	expect(await older.run()).toBe("leaving");
	expect(older.input.move).toHaveBeenCalledTimes(1);
});

it("keeps running, and says how to do it by hand, when the move fails", async () => {
	const { input, run } = setup({
		move: vi.fn(() => {
			throw new Error("disk full");
		}),
	});
	expect(await run()).toBe("stay");
	expect(input.failed).toHaveBeenCalledTimes(1);
	// Cancelled at the password prompt: no error to show.
	const cancelled = setup({ move: vi.fn(() => false) });
	expect(await cancelled.run()).toBe("stay");
	expect(cancelled.input.failed).not.toHaveBeenCalled();
});

it("orders versions, betas before their release", () => {
	expect(isNewer("0.2.0-beta.13", "0.2.0-beta.9")).toBe(true);
	expect(isNewer("0.2.0", "0.2.0-beta.13")).toBe(true);
	expect(isNewer("0.2.0-beta.13", "0.2.0")).toBe(false);
	expect(isNewer("0.2.0-beta.13", "0.2.0-beta.13")).toBe(false);
	expect(isNewer("0.10.0", "0.9.9")).toBe(true);
});
