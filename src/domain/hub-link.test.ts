import { describe, expect, it } from "vitest";
import {
	BACKOFF_CAP_MS,
	HIDDEN_RETRY_MS,
	HUB_NOTICE_AFTER_MS,
	type HubLinkEvent,
	type HubLinkState,
	hubLinkReduce,
	hubNotice,
	INITIAL_HUB_LINK,
	reconnectDelayMs,
} from "./hub-link";

const apply = (state: HubLinkState, events: readonly HubLinkEvent[]) =>
	events.reduce(hubLinkReduce, state);
const at = (kind: HubLinkEvent["kind"], time: number): HubLinkEvent =>
	({ kind, at: time }) as HubLinkEvent;

describe("reconnectDelayMs: backoff while visible, slow only when hidden", () => {
	const none = () => 0.5; // no jitter
	it("doubles from one second to the 30 s cap while the tab is visible", () => {
		expect(
			[0, 1, 2, 3, 4, 5, 6, 20].map((n) => reconnectDelayMs(n, true, none)),
		).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
		expect(BACKOFF_CAP_MS).toBe(30_000);
	});
	it("jitters by a quarter either way", () => {
		expect(reconnectDelayMs(2, true, () => 0)).toBe(3_000);
		expect(reconnectDelayMs(2, true, () => 1)).toBe(5_000);
	});
	it("is the slow retry only for a hidden tab", () => {
		expect(reconnectDelayMs(0, false, none)).toBe(HIDDEN_RETRY_MS);
		expect(reconnectDelayMs(9, false, none)).toBe(HIDDEN_RETRY_MS);
	});
});

describe("hubNotice: calm, short-lived, and never a frozen claim", () => {
	const t0 = 1_000_000;
	const live = apply(INITIAL_HUB_LINK, [at("open", t0)]);
	const down = hubLinkReduce(live, at("close", t0 + 10_000));
	it("says nothing while the socket delivers, or before it ever did", () => {
		expect(hubNotice(live, t0 + 1_000)).toBeNull();
		expect(
			hubNotice(hubLinkReduce(INITIAL_HUB_LINK, at("close", t0)), t0 + 60_000),
		).toBeNull();
	});
	it("waits out a blip: nothing until the connection has been down about 5 s", () => {
		expect(hubNotice(down, t0 + 10_000 + HUB_NOTICE_AFTER_MS - 1)).toBeNull();
		expect(hubNotice(down, t0 + 10_000 + HUB_NOTICE_AFTER_MS)).toEqual({
			kind: "reconnecting",
		});
	});
	it("clears on ANY signal after the drop: a hub message, a successful call, a reopened socket", () => {
		for (const signal of ["message", "httpOk", "open"] as const) {
			const later = hubLinkReduce(down, at(signal, t0 + 20_000));
			expect(hubNotice(later, t0 + 60_000)).toBeNull();
		}
	});
	it("says offline at once when the browser is offline, and clears when it is back and heard", () => {
		const offline = hubLinkReduce(live, at("offline", t0 + 5_000));
		expect(hubNotice(offline, t0 + 5_001)).toEqual({ kind: "offline" });
		const back = apply(offline, [
			at("online", t0 + 9_000),
			at("message", t0 + 9_500),
		]);
		expect(hubNotice(back, t0 + 30_000)).toBeNull();
	});
	it("a deploy's build mismatch is the calm update prompt, never Reconnecting", () => {
		const mismatch = hubLinkReduce(down, at("deployMismatch", t0 + 11_000));
		expect(hubNotice(mismatch, t0 + 60_000)).toEqual({ kind: "update" });
		expect(
			hubNotice(
				hubLinkReduce(live, at("deployMismatch", t0 + 11_000)),
				t0 + 12_000,
			),
		).toEqual({
			kind: "update",
		});
	});
});

describe("the notice always clears once a connection signal arrives (every ordering)", () => {
	const EVENTS: readonly Exclude<HubLinkEvent["kind"], "deployMismatch">[] = [
		"open",
		"message",
		"close",
		"error",
		"online",
		"offline",
		"visible",
		"hidden",
		"timer",
		"capReplaced",
		"notOffered",
		"httpOk",
	];
	const SIGNALS = ["open", "message", "httpOk"] as const;
	const run = (kinds: readonly (typeof EVENTS)[number][]) => {
		let state = INITIAL_HUB_LINK;
		let now = 1_000_000;
		for (const kind of kinds) {
			now += 3_000;
			state = hubLinkReduce(state, { kind, at: now } as HubLinkEvent);
		}
		return { state, now };
	};
	const stuck = (kinds: readonly (typeof EVENTS)[number][]) => {
		const { state, now } = run(kinds);
		// Whatever happened, a signal now (with the browser online) must clear it.
		for (const signal of SIGNALS) {
			const heard = apply(
				hubLinkReduce(state, { kind: "online", at: now + 1 }),
				[{ kind: signal, at: now + 2 } as HubLinkEvent],
			);
			const notice = hubNotice(heard, now + 60_000);
			if (notice !== null)
				return `${kinds.join(",")} then ${signal} still shows ${notice.kind}`;
		}
		return null;
	};

	it("every sequence of up to five events", () => {
		const failures: string[] = [];
		const walk = (prefix: (typeof EVENTS)[number][]) => {
			if (prefix.length) {
				const problem = stuck(prefix);
				if (problem) failures.push(problem);
			}
			if (prefix.length === 5 || failures.length > 3) return;
			for (const kind of EVENTS) walk([...prefix, kind]);
		};
		walk([]);
		expect(failures.slice(0, 3)).toEqual([]);
	});

	it("a seeded sample of longer sequences", () => {
		let seed = 20261129;
		const random = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};
		const failures: string[] = [];
		for (let round = 0; round < 5_000 && failures.length < 3; round++) {
			const length = 6 + Math.floor(random() * 10);
			const kinds = Array.from(
				{ length },
				() =>
					EVENTS[
						Math.floor(random() * EVENTS.length)
					] as (typeof EVENTS)[number],
			);
			const problem = stuck(kinds);
			if (problem) failures.push(problem);
		}
		expect(failures).toEqual([]);
	});

	it("never shows Reconnecting unless it has been down 5 s, whatever the order", () => {
		let seed = 424242;
		const random = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};
		for (let round = 0; round < 3_000; round++) {
			let state = INITIAL_HUB_LINK;
			let now = 1_000_000;
			for (let step = 0; step < 12; step++) {
				now += Math.floor(random() * 4_000);
				state = hubLinkReduce(state, {
					kind: EVENTS[
						Math.floor(random() * EVENTS.length)
					] as (typeof EVENTS)[number],
					at: now,
				} as HubLinkEvent);
				const notice = hubNotice(state, now);
				if (notice?.kind === "reconnecting")
					expect(now - (state.downSince ?? now)).toBeGreaterThanOrEqual(
						HUB_NOTICE_AFTER_MS,
					);
			}
		}
	});
});
