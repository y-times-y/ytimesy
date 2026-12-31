import { describe, expect, it } from "vitest";
import {
	LOOKING_FRESH_MS,
	NOTICE_DEFAULTS,
	noticeBody,
	noticeShows,
	parseLooking,
	parseNoticeSettings,
} from "./thread-notices";

describe("a thread's notification", () => {
	it("says what happened, and what it waits on", () => {
		expect(noticeBody("finished")).toBe("Finished");
		expect(noticeBody("failed", "failed")).toBe("Failed");
		expect(noticeBody("needs-you", "question")).toBe("Has a question for you");
		expect(noticeBody("needs-you", "push")).toBe(
			"Push waits for your approval",
		);
		expect(noticeBody("needs-you", "computer")).toBe(
			"Wants to use your computer",
		);
		expect(noticeBody("needs-you")).toBe("Needs you");
	});

	const base = {
		chatId: "a",
		outcome: "finished" as const,
		settings: NOTICE_DEFAULTS,
		onScreen: null,
		elsewhere: null,
		now: 1_000_000,
	};

	it("shows unless that very thread is being looked at", () => {
		expect(noticeShows(base)).toBe(true);
		expect(noticeShows({ ...base, onScreen: "b" })).toBe(true);
		expect(noticeShows({ ...base, onScreen: "a" })).toBe(false);
	});

	it("counts another window that shows it, until that is old news", () => {
		const at = base.now - 1000;
		expect(noticeShows({ ...base, elsewhere: { chatId: "a", at } })).toBe(
			false,
		);
		expect(noticeShows({ ...base, elsewhere: { chatId: "b", at } })).toBe(true);
		const old = base.now - LOOKING_FRESH_MS;
		expect(noticeShows({ ...base, elsewhere: { chatId: "a", at: old } })).toBe(
			true,
		);
	});

	it("follows the switches; a failure goes with needs you", () => {
		const quiet = { needsYou: true, finished: false };
		expect(noticeShows({ ...base, settings: quiet })).toBe(false);
		expect(noticeShows({ ...base, outcome: "failed", settings: quiet })).toBe(
			true,
		);
		const off = { needsYou: false, finished: true };
		expect(noticeShows({ ...base, outcome: "failed", settings: off })).toBe(
			false,
		);
		expect(noticeShows({ ...base, outcome: "needs-you", settings: off })).toBe(
			false,
		);
	});

	it("reads saved values, and defaults for anything else", () => {
		expect(parseNoticeSettings(null)).toEqual(NOTICE_DEFAULTS);
		expect(parseNoticeSettings("nonsense")).toEqual(NOTICE_DEFAULTS);
		expect(parseNoticeSettings("null")).toEqual(NOTICE_DEFAULTS);
		expect(parseNoticeSettings('{"finished":false}')).toEqual({
			needsYou: true,
			finished: false,
		});
		expect(parseLooking("nonsense")).toBeNull();
		expect(parseLooking('{"chatId":"a"}')).toBeNull();
		expect(parseLooking('{"chatId":"a","at":5}')).toEqual({
			chatId: "a",
			at: 5,
		});
	});
});
