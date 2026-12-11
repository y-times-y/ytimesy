import { describe, expect, it, vi } from "vitest";
import {
	alreadyStarredFromStatus,
	createIdleWatch,
	readMessagesSent,
	recordMessageSent,
	STAR_PROMPT_IDLE_MS,
	STAR_PROMPT_MIN_MESSAGES,
	starPromptBusy,
	starPromptEligible,
	starResultFromStatus,
} from "./star-prompt";

const eligible = (changes: Partial<Parameters<typeof starPromptEligible>[0]>) =>
	starPromptEligible({
		messagesSent: STAR_PROMPT_MIN_MESSAGES,
		shownThisSession: false,
		decided: false,
		...changes,
	});

describe("who is asked to star the repository", () => {
	it("waits for six sent messages", () => {
		expect(STAR_PROMPT_MIN_MESSAGES).toBe(6);
		expect(eligible({ messagesSent: 0 })).toBe(false);
		expect(eligible({ messagesSent: 5 })).toBe(false);
		expect(eligible({ messagesSent: 6 })).toBe(true);
		expect(eligible({ messagesSent: 40 })).toBe(true);
	});
	it("asks at most once per app session", () => {
		expect(eligible({ shownThisSession: true })).toBe(false);
	});
	it("never asks again after a dismissal, a star or an existing star", () => {
		expect(eligible({ decided: true })).toBe(false);
	});
});

describe("the message count", () => {
	const memory = () => {
		const values = new Map<string, string>();
		return {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value),
		};
	};
	it("counts every send and survives a reload", () => {
		const storage = memory();
		expect(readMessagesSent(storage)).toBe(0);
		for (let i = 0; i < 6; i++) recordMessageSent(storage);
		expect(readMessagesSent(storage)).toBe(6);
	});
	it("reads zero from missing, broken or blocked storage", () => {
		expect(readMessagesSent(undefined)).toBe(0);
		const broken = memory();
		broken.setItem("ytimesy.messages-sent", "nope");
		expect(readMessagesSent(broken)).toBe(0);
		const blocked = {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
		};
		expect(readMessagesSent(blocked)).toBe(0);
		expect(() => recordMessageSent(blocked)).not.toThrow();
	});
});

describe("the quiet moment", () => {
	function watch(blocked = () => false) {
		vi.useFakeTimers();
		const onIdle = vi.fn();
		const idle = createIdleWatch({
			idleMs: STAR_PROMPT_IDLE_MS,
			blocked,
			onIdle,
		});
		return { idle, onIdle };
	}

	it("fires after 30 seconds with no input", () => {
		expect(STAR_PROMPT_IDLE_MS).toBe(30_000);
		const { onIdle } = watch();
		vi.advanceTimersByTime(29_999);
		expect(onIdle).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(onIdle).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it("starts over on any input", () => {
		const { idle, onIdle } = watch();
		vi.advanceTimersByTime(20_000);
		idle.input();
		vi.advanceTimersByTime(20_000);
		expect(onIdle).not.toHaveBeenCalled();
		vi.advanceTimersByTime(10_000);
		expect(onIdle).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it("waits another quiet period while a menu, dialog or typed draft is open", () => {
		let busy = true;
		const { onIdle } = watch(() => busy);
		vi.advanceTimersByTime(30_000);
		expect(onIdle).not.toHaveBeenCalled();
		busy = false;
		vi.advanceTimersByTime(30_000);
		expect(onIdle).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it("fires once and stops cleanly", () => {
		const { idle, onIdle } = watch();
		vi.advanceTimersByTime(90_000);
		expect(onIdle).toHaveBeenCalledTimes(1);
		const second = watch();
		second.idle.stop();
		vi.advanceTimersByTime(90_000);
		expect(second.onIdle).not.toHaveBeenCalled();
		idle.stop();
		vi.useRealTimers();
	});
});

describe("a busy moment", () => {
	const doc = (
		open: boolean,
		active: {
			tagName: string;
			value?: string;
			textContent?: string;
			isContentEditable?: boolean;
		} | null,
	) => ({
		querySelector: () => (open ? {} : null),
		activeElement: active,
	});
	it("is busy while a menu, dialog or popover is open", () => {
		expect(starPromptBusy(doc(true, null))).toBe(true);
		expect(starPromptBusy(doc(false, null))).toBe(false);
	});
	it("is busy while the composer has focus with text in it", () => {
		expect(
			starPromptBusy(doc(false, { tagName: "TEXTAREA", value: "fix it" })),
		).toBe(true);
		expect(
			starPromptBusy(doc(false, { tagName: "TEXTAREA", value: "  " })),
		).toBe(false);
		expect(starPromptBusy(doc(false, { tagName: "INPUT", value: "x" }))).toBe(
			true,
		);
		expect(
			starPromptBusy(
				doc(false, {
					tagName: "DIV",
					isContentEditable: true,
					textContent: "draft",
				}),
			),
		).toBe(true);
		expect(starPromptBusy(doc(false, { tagName: "BUTTON" }))).toBe(false);
	});
});

describe("GitHub answers", () => {
	it("reads an existing star", () => {
		expect(alreadyStarredFromStatus(204)).toBe(true);
		expect(alreadyStarredFromStatus(404)).toBe(false);
		// Not allowed to read stars: unknown, so the card may still ask.
		expect(alreadyStarredFromStatus(403)).toBe(false);
	});
	it("tells a star from a token that may not star", () => {
		expect(starResultFromStatus(204)).toBe("starred");
		expect(starResultFromStatus(304)).toBe("starred");
		expect(starResultFromStatus(401)).toBe("not-allowed");
		expect(starResultFromStatus(403)).toBe("not-allowed");
		expect(starResultFromStatus(404)).toBe("not-allowed");
		expect(starResultFromStatus(500)).toBe("failed");
	});
});
