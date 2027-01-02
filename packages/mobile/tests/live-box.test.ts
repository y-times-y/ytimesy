import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveBox } from "#/domain/phone-agents";

const box = (working: number, needs = 0): LiveBox => ({
	title: `${working} working`,
	working,
	needs,
	rows: [],
	more: 0,
});

const phone = vi.hoisted(() => ({
	state: "active",
	waiting: new Set<(state: string) => void>(),
	server: null as unknown,
	fails: 0,
	shown: [] as { boxes: unknown[]; ended: boolean }[],
	chats: [] as { id: string; turnStatus: string }[],
	changed: new Set<() => void>(),
	refuses: false,
}));
vi.mock("react-native", () => ({
	AppState: {
		get currentState() {
			return phone.state;
		},
		addEventListener: (_: string, listener: (state: string) => void) => {
			phone.waiting.add(listener);
			return { remove: () => phone.waiting.delete(listener) };
		},
	},
}));
vi.mock("@/lib/api", () => ({
	getJson: async () => {
		if (phone.fails-- > 0) throw new Error("offline");
		return { box: phone.server };
	},
}));
vi.mock("@/stores/app", () => ({
	useApp: {
		getState: () => ({ chats: phone.chats }),
		subscribe: (listener: () => void) => {
			phone.changed.add(listener);
			return () => phone.changed.delete(listener);
		},
	},
}));
vi.mock("@/widgets/agents-box", () => {
	const handle = (shown: (typeof phone.shown)[number]) => ({
		update: async (next: unknown) => void shown.boxes.push(next),
		end: async () => {
			shown.ended = true;
		},
		getPushToken: async () => `token-${phone.shown.indexOf(shown)}`,
		addPushTokenListener: () => ({ remove: () => undefined }),
	});
	return {
		agentsBoxes: {
			start: (first: unknown) => {
				if (phone.refuses) throw new Error("not allowed");
				const shown = { boxes: [first], ended: false };
				phone.shown.push(shown);
				return handle(shown);
			},
			getInstances: () => phone.shown.filter((s) => !s.ended).map(handle),
		},
	};
});

import { endLiveBox, keepLiveBox, liveBoxToken } from "../src/stores/live-box";

let wanted = true;
const told = vi.fn();
let kept: ReturnType<typeof keepLiveBox> = null;
const begin = async () => {
	kept = keepLiveBox(() => wanted, told);
	await vi.advanceTimersByTimeAsync(10);
};
const work = async (...running: string[]) => {
	phone.chats = running.map((id) => ({ id, turnStatus: "running" }));
	for (const listener of phone.changed) listener();
	await vi.advanceTimersByTimeAsync(1_000);
};
const live = () => phone.shown.filter((shown) => !shown.ended);

beforeEach(async () => {
	vi.useFakeTimers();
	Object.assign(phone, {
		state: "active",
		server: null,
		fails: 0,
		shown: [],
		chats: [],
		refuses: false,
	});
	wanted = true;
	await endLiveBox();
	told.mockClear();
});
afterEach(() => {
	kept?.stop();
	expect(phone.changed.size + phone.waiting.size).toBe(0);
	vi.useRealTimers();
});

it("starts when work starts, and tells the server where it is", async () => {
	await begin();
	expect(live()).toHaveLength(0);
	phone.server = box(1);
	await work("a");
	expect(live()).toHaveLength(1);
	expect(liveBoxToken()).toBe("token-0");
	expect(told).toHaveBeenCalledOnce();
	phone.server = box(2);
	await work("a", "b");
	expect(live()).toHaveLength(1);
	expect(live()[0]?.boxes).toEqual([box(1), box(2)]);
	expect(told).toHaveBeenCalledOnce();
});

it("leaves once the work is over, and stays while something waits", async () => {
	phone.server = box(1);
	await begin();
	phone.server = box(0, 1);
	await work();
	kept?.show();
	await vi.advanceTimersByTimeAsync(10);
	expect(live()).toHaveLength(1);
	phone.server = box(0);
	kept?.show();
	await vi.advanceTimersByTimeAsync(10);
	expect(live()).toHaveLength(0);
	expect(liveBoxToken()).toBeNull();
});

it("is not there when switched off, nor started from the background", async () => {
	phone.server = box(1);
	wanted = false;
	await begin();
	expect(live()).toHaveLength(0);
	wanted = true;
	phone.state = "background";
	await work("a");
	expect(live()).toHaveLength(0);
	phone.state = "active";
	for (const listener of phone.waiting) listener("active");
	await vi.advanceTimersByTimeAsync(10);
	expect(live()).toHaveLength(1);
	wanted = false;
	kept?.show();
	await vi.advanceTimersByTimeAsync(10);
	expect(live()).toHaveLength(0);
});

it("tries again when offline, and takes a refusal quietly", async () => {
	phone.server = box(1);
	phone.fails = 1;
	await begin();
	expect(live()).toHaveLength(0);
	await vi.advanceTimersByTimeAsync(3_100);
	expect(live()).toHaveLength(1);
	await endLiveBox();
	phone.refuses = true;
	kept?.show();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(live()).toHaveLength(0);
});
