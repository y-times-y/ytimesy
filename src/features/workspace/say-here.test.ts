import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PAGE_RINGS_MS, parseHere } from "#/domain/person-presence";
import { notePhones, noteShownThread, ringsHere, sayHere } from "./say-here";

const frames: string[] = [];
const send = (frame: string) => frames.push(frame) > 0;
const heard = () => frames.map(parseHere);
let front = true;
let stop = () => {};

beforeEach(() => {
	vi.useFakeTimers();
	frames.length = 0;
	front = true;
	const saved = new Map<string, string>();
	vi.stubGlobal(
		"window",
		Object.assign(new EventTarget(), {
			localStorage: {
				getItem: (key: string) => saved.get(key) ?? null,
				setItem: (key: string, value: string) => saved.set(key, value),
				removeItem: (key: string) => saved.delete(key),
			},
		}),
	);
	vi.stubGlobal("document", { hidden: false, hasFocus: () => front });
	vi.stubGlobal("Notification", { permission: "granted" });
	noteShownThread("a");
});
afterEach(() => {
	stop();
	notePhones(null);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it("says it once, again after a minute in use, and at once when the thread changes", async () => {
	stop = sayHere(send);
	await pass(2_000);
	expect(heard()).toEqual([{ chatId: "a", needsYou: true, finished: true }]);
	noteShownThread("b");
	noteShownThread("c");
	await pass(2_000);
	expect(heard().map((here) => here?.chatId)).toEqual(["a", "c"]);
	for (let i = 0; i < 6; i++) {
		window.dispatchEvent(new Event("keydown"));
		await pass(15_000);
	}
	expect(frames).toHaveLength(3);
});

it("a page left alone stops, and is here again at the next key", async () => {
	stop = sayHere(send);
	await pass(10 * 60_000);
	expect(frames.length).toBeLessThanOrEqual(2);
	const before = frames.length;
	window.dispatchEvent(new Event("keydown"));
	await pass(2_000);
	expect(frames).toHaveLength(before + 1);
});

it("the app counts work in another window, with no thread in front", async () => {
	front = false;
	stop = sayHere(send);
	await pass(60_000);
	expect(frames).toEqual([]);
	let idle = 3;
	Object.assign(window, { ytimesyDesktop: { idleSeconds: async () => idle } });
	await pass(15_000);
	expect(heard().at(-1)).toMatchObject({ chatId: null });
	const before = frames.length;
	idle = 600;
	await pass(5 * 60_000);
	expect(frames).toHaveLength(before);
});

it("without permission it says this computer does not ring", async () => {
	vi.stubGlobal("Notification", { permission: "denied" });
	stop = sayHere(send);
	await pass(2_000);
	expect(heard()).toEqual([{ chatId: "a", needsYou: false, finished: false }]);
});

it("it leaves the ring to a phone only once nobody has been here for a while", async () => {
	stop = sayHere(send);
	await pass(2_000);
	expect(ringsHere("finished")).toBe(true);
	notePhones({ needsYou: true, finished: false });
	expect(ringsHere("needsYou")).toBe(true);
	await pass(60_000 + PAGE_RINGS_MS);
	expect(ringsHere("needsYou")).toBe(false);
	expect(ringsHere("finished")).toBe(true);
});

it("a frame the socket did not take is not counted as said", async () => {
	// The window itself remembers what the tests before said.
	vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
	stop = sayHere(() => false);
	await pass(2_000);
	notePhones({ needsYou: true, finished: true });
	expect(ringsHere("finished")).toBe(false);
});
