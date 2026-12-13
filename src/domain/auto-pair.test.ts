import { expect, it, vi } from "vitest";
import {
	autoPairAction,
	COMPUTER_TURNED_OFF,
	COMPUTER_UNKNOWN,
	computerKeyBoundThisRun,
	markComputerKeyBound,
	REMOVED_COMPUTER_NOTE,
	runAutoPair,
	shouldBindComputerKey,
	turnOnComputer,
} from "./auto-pair";
import type { DevicePairing, LocalChatsState } from "./desktop-bridge";

const NOW = 1_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const state = (over: Partial<LocalChatsState> = {}): LocalChatsState => ({
	paired: false,
	deviceId: null,
	lastDeviceId: null,
	autoPair: true,
	expiresAt: null,
	runner: "off",
	running: 0,
	providers: [],
	folders: [],
	...over,
});
const pairing: DevicePairing = {
	deviceId: "d1",
	identity: "ytdi1.a.b",
	edgeUrl: "https://edge.ytimesy.com",
	expiresAt: NOW + 30 * DAY,
};

it("pairs an unpaired app on first run, once the server has local chats on", () => {
	expect(
		autoPairAction({ local: state(), serverEnabled: true, now: NOW }),
	).toEqual({ kind: "pair" });
	// Not before the answer, and not when local chats are off for the account.
	expect(
		autoPairAction({ local: state(), serverEnabled: undefined, now: NOW }),
	).toEqual({ kind: "none" });
	expect(
		autoPairAction({ local: state(), serverEnabled: false, now: NOW }),
	).toEqual({ kind: "none" });
	// A browser has no app state at all.
	expect(
		autoPairAction({ local: null, serverEnabled: true, now: NOW }),
	).toEqual({ kind: "none" });
});

it("renews the same computer after an unpair that was not the person's choice", () => {
	expect(
		autoPairAction({
			local: state({ lastDeviceId: "d1" }),
			serverEnabled: true,
			now: NOW,
		}),
	).toEqual({ kind: "renew", deviceId: "d1", paired: false });
});

it("stays off after the person turned the computer off, and in an older app", () => {
	expect(
		autoPairAction({
			local: state({ autoPair: false, lastDeviceId: "d1" }),
			serverEnabled: true,
			now: NOW,
		}),
	).toEqual({ kind: "none" });
	expect(
		autoPairAction({
			local: state({ autoPair: undefined }),
			serverEnabled: true,
			now: NOW,
		}),
	).toEqual({ kind: "none" });
});

it("renews the identity quietly while it runs, a week before it ends", () => {
	const paired = (expiresAt: number) =>
		state({ paired: true, deviceId: "d1", expiresAt });
	expect(
		autoPairAction({
			local: paired(NOW + 3 * DAY),
			serverEnabled: true,
			now: NOW,
		}),
	).toEqual({ kind: "renew", deviceId: "d1", paired: true });
	expect(
		autoPairAction({
			local: paired(NOW + 20 * DAY),
			serverEnabled: true,
			now: NOW,
		}),
	).toEqual({ kind: "none" });
});

const deps = () => ({
	renew: vi.fn(async () => pairing),
	pairNew: vi.fn(async () => pairing),
	pair: vi.fn(async () => undefined),
	turnOff: vi.fn(async () => undefined),
});

it("pairs with no prompt", async () => {
	const d = deps();
	expect(await runAutoPair({ kind: "pair" }, d)).toBe("paired");
	expect(d.pair).toHaveBeenCalledWith(pairing);
	expect(d.turnOff).not.toHaveBeenCalled();
});

it("does not re-pair a computer its owner removed: it stays off with the note", async () => {
	const d = deps();
	d.renew.mockRejectedValue(new Error(COMPUTER_TURNED_OFF));
	expect(
		await runAutoPair({ kind: "renew", deviceId: "d1", paired: false }, d),
	).toBe("turned-off");
	expect(d.turnOff).toHaveBeenCalledWith(REMOVED_COMPUTER_NOTE);
	expect(d.pairNew).not.toHaveBeenCalled();
	expect(d.pair).not.toHaveBeenCalled();
});

it("pairs anew when the server does not know the computer (reset database, other account)", async () => {
	const d = deps();
	d.renew.mockRejectedValue(new Error(COMPUTER_UNKNOWN));
	expect(
		await runAutoPair({ kind: "renew", deviceId: "d1", paired: false }, d),
	).toBe("paired");
	expect(d.pairNew).toHaveBeenCalledOnce();
});

it("adds no second computer when the connection fails", async () => {
	const d = deps();
	d.renew.mockRejectedValue(new Error("Failed to fetch"));
	expect(
		await runAutoPair({ kind: "renew", deviceId: "d1", paired: false }, d),
	).toBe("failed");
	expect(d.pairNew).not.toHaveBeenCalled();
	d.pairNew.mockRejectedValue(new Error("offline"));
	expect(await runAutoPair({ kind: "pair" }, d)).toBe("failed");
});

it("renewing a paired computer the server forgot is left to the stale check", async () => {
	const d = deps();
	d.renew.mockRejectedValue(new Error(COMPUTER_UNKNOWN));
	expect(
		await runAutoPair({ kind: "renew", deviceId: "d1", paired: true }, d),
	).toBe("failed");
	expect(d.pairNew).not.toHaveBeenCalled();
});

it("an app paired before the install key existed binds it once, at its next start", () => {
	const key = "33333333-3333-4333-8333-333333333333";
	const paired = state({ paired: true, deviceId: "d1", computerKey: key });
	expect(shouldBindComputerKey(paired, false)).toEqual({
		deviceId: "d1",
		computerKey: key,
	});
	// Once per run, only when paired and the app has a key (older apps have none).
	expect(shouldBindComputerKey(paired, true)).toBeNull();
	expect(shouldBindComputerKey(state({ paired: false }), false)).toBeNull();
	expect(
		shouldBindComputerKey(state({ paired: true, deviceId: "d1" }), false),
	).toBeNull();
	expect(shouldBindComputerKey(null, false)).toBeNull();
});

it("binds the key once per run of the window, not on every load of its page (a bind re-pairs, which restarts the runner and cuts what other devices hold live)", () => {
	const kept = new Map<string, string>();
	const storage = {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
	};
	expect(computerKeyBoundThisRun(storage, "d1")).toBe(false);
	markComputerKeyBound(storage, "d1");
	// The page loads again (a reload, Settings opened by its address): still bound.
	expect(computerKeyBoundThisRun(storage, "d1")).toBe(true);
	expect(computerKeyBoundThisRun(storage, "d2")).toBe(false);
	// Storage that throws (blocked) counts as not bound: binding is harmless once more.
	const blocked = {
		getItem: () => {
			throw new Error("blocked");
		},
		setItem: () => {
			throw new Error("blocked");
		},
	};
	expect(computerKeyBoundThisRun(blocked, "d1")).toBe(false);
	expect(() => markComputerKeyBound(blocked, "d1")).not.toThrow();
});

it("turning the computer back on brings back the same computer when the server still has it", async () => {
	const d = deps();
	expect(await turnOnComputer("d1", d)).toBe("renewed");
	expect(d.renew).toHaveBeenCalledWith("d1");
	expect(d.pair).toHaveBeenCalledWith(pairing);
	expect(d.pairNew).not.toHaveBeenCalled();
});

it("turning on pairs a new computer when the old one was removed or is unknown (the person chose that)", async () => {
	for (const message of [COMPUTER_TURNED_OFF, COMPUTER_UNKNOWN]) {
		const d = deps();
		d.renew.mockRejectedValue(new Error(message));
		expect(await turnOnComputer("d1", d)).toBe("paired");
		expect(d.pairNew).toHaveBeenCalledOnce();
	}
	const first = deps();
	expect(await turnOnComputer(null, first)).toBe("paired");
	expect(first.renew).not.toHaveBeenCalled();
});

it("turning on adds no second computer when the connection fails", async () => {
	const d = deps();
	d.renew.mockRejectedValue(new Error("Failed to fetch"));
	await expect(turnOnComputer("d1", d)).rejects.toThrow("Failed to fetch");
	expect(d.pairNew).not.toHaveBeenCalled();
});
