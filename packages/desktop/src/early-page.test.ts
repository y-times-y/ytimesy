import { describe, expect, it, vi } from "vitest";
import { holdFirstPage, loadFirstPage } from "./early-page";

const ORIGIN = "https://app.test";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function gate<T = void>() {
	let open: (value: T) => void = () => {};
	const promise = new Promise<T>((resolve) => {
		open = resolve;
	});
	return { promise, open };
}

describe("holdFirstPage", () => {
	it("holds the page's answer until the app is ready, then steps aside", async () => {
		const ready = gate();
		const onHeadersReceived = vi.fn();
		holdFirstPage({ onHeadersReceived }, ORIGIN, ready.promise);
		const [filter, listener] = onHeadersReceived.mock.calls[0] ?? [];
		expect(filter).toEqual({ urls: [`${ORIGIN}/*`], types: ["mainFrame"] });
		const answer = vi.fn();
		listener({}, answer);
		await settle();
		expect(answer).not.toHaveBeenCalled();
		ready.open();
		await settle();
		expect(answer).toHaveBeenCalledExactlyOnceWith({});
		expect(onHeadersReceived).toHaveBeenLastCalledWith(null);
		// An answer that was already on its way to the listener passes at once.
		const late = vi.fn();
		listener({}, late);
		expect(late).toHaveBeenCalledExactlyOnceWith({});
	});
});

describe("loadFirstPage", () => {
	const run = (input: { target?: string | null; started?: boolean }) => {
		const first = gate<string>();
		const loads: string[] = [];
		const done = loadFirstPage({
			origin: ORIGIN,
			target: input.target ?? null,
			started: () => input.started ?? false,
			first: first.promise,
			load: (url) => loads.push(url),
		});
		return { first, loads, done };
	};

	it("asks for the app's page before the app has started, once", async () => {
		const { first, loads, done } = run({});
		expect(loads).toEqual([ORIGIN]);
		first.open(ORIGIN);
		await done;
		expect(loads).toEqual([ORIGIN]);
	});

	it("goes to the link the app was started with instead", async () => {
		const { first, loads, done } = run({});
		first.open(`${ORIGIN}/thread/1`);
		await done;
		expect(loads.at(-1)).toBe(`${ORIGIN}/thread/1`);
	});

	it("a window opened for a page loads that page alone", async () => {
		const { loads, done } = run({ target: `${ORIGIN}/thread/2` });
		await done;
		expect(loads).toEqual([`${ORIGIN}/thread/2`]);
	});
});
