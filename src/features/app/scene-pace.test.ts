import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onScenePace } from "./scene-pace";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function open() {
	let focused = true;
	const view = Object.assign(new EventTarget(), {
		document: { hasFocus: () => focused },
	});
	const heard: number[] = [];
	const stop = onScenePace((pace) => heard.push(pace), view as never);
	return {
		heard,
		stop,
		does: (name: string) => view.dispatchEvent(new Event(name)),
		focus(next: boolean) {
			focused = next;
			view.dispatchEvent(new Event(next ? "focus" : "blur"));
			vi.advanceTimersByTime(1);
		},
	};
}

it("60 while the person uses the window, 30 a minute after the last touch, 60 at the next one", () => {
	const { heard, does } = open();
	expect(heard).toEqual([60]);
	vi.advanceTimersByTime(50_000);
	does("pointermove");
	vi.advanceTimersByTime(50_000);
	expect(heard).toEqual([60]);
	vi.advanceTimersByTime(11_000);
	expect(heard).toEqual([60, 30]);
	does("keydown");
	expect(heard).toEqual([60, 30, 60]);
});

it("30 as soon as another window is in front, also while the pointer crosses this one", () => {
	const { heard, does, focus } = open();
	focus(false);
	does("pointermove");
	expect(heard).toEqual([60, 30]);
	focus(true);
	expect(heard).toEqual([60, 30, 60]);
});

it("a click into a mod's own page takes the focus, not the window's", () => {
	const { heard, does } = open();
	does("blur");
	vi.advanceTimersByTime(1);
	expect(heard).toEqual([60]);
});

it("says nothing once stopped", () => {
	const { heard, stop, focus } = open();
	stop();
	focus(false);
	vi.advanceTimersByTime(120_000);
	expect(heard).toEqual([60]);
});
