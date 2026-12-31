import { describe, expect, it } from "vitest";
import {
	computerPhoneNotice,
	type EndedThread,
	notificationThread,
	phoneNotice,
	phoneRegistration,
} from "./phone-notifications";

const ended: EndedThread = {
	projectId: "p1",
	sessionId: "s1",
	title: "Fix checkout",
	superAgent: false,
	asked: true,
	goesOn: false,
	turnStatus: "completed",
	waitingOn: null,
};

describe("what the phone says when a turn ends", () => {
	it("a finished thread, by its title", () => {
		expect(phoneNotice(ended)).toEqual({
			setting: "finished",
			title: "Fix checkout",
			body: "Finished",
			thread: { projectId: "p1", sessionId: "s1" },
		});
	});

	it("what it waits on, even when more is queued", () => {
		expect(
			phoneNotice({ ...ended, waitingOn: "question", goesOn: true }),
		).toMatchObject({ setting: "needsYou", body: "Has a question for you" });
	});

	it("a failure, with the ones that need the person", () => {
		expect(
			phoneNotice({ ...ended, turnStatus: "failed", waitingOn: "failed" }),
		).toMatchObject({ setting: "needsYou", body: "Failed" });
	});

	it("nothing while the thread goes on by itself", () => {
		expect(phoneNotice({ ...ended, goesOn: true })).toBeNull();
	});

	it("a Super agent only when asked, or when it needs the person", () => {
		const wake = { ...ended, superAgent: true, asked: false };
		expect(phoneNotice(wake)).toBeNull();
		expect(phoneNotice({ ...wake, asked: true })?.title).toBe("Super agent");
		expect(phoneNotice({ ...wake, waitingOn: "plan" })).not.toBeNull();
	});
});

it("takes only Expo push tokens", () => {
	const settings = { needsYou: true, finished: false };
	const ok = (token: string) =>
		phoneRegistration.safeParse({ ...settings, token }).success;
	expect(ok("ExponentPushToken[abcdefgh12345678]")).toBe(true);
	expect(ok("https://example.com/hook")).toBe(false);
	expect(ok("ExponentPushToken[a b]")).toBe(false);
});

it("a computer's thread by its computer, never its title", () => {
	const on = { deviceId: "d1", platform: "darwin", sessionId: "s1" };
	expect(computerPhoneNotice({ ...on, end: "finished" })).toEqual({
		setting: "finished",
		title: "A thread on your Mac",
		body: "Finished",
		thread: { deviceId: "d1", sessionId: "s1" },
	});
	expect(
		computerPhoneNotice({ ...on, platform: "linux", end: "failed" }),
	).toMatchObject({
		setting: "needsYou",
		title: "A thread on your computer",
		body: "Failed",
	});
	expect(computerPhoneNotice({ ...on, end: "question" })).toMatchObject({
		setting: "needsYou",
		body: "Has a question for you",
	});
});

it("opens a thread by its project or its computer, not by its id alone", () => {
	const reads = (data: unknown) => notificationThread.safeParse(data).success;
	expect(reads({ projectId: "p", sessionId: "s" })).toBe(true);
	expect(reads({ deviceId: "d", sessionId: "s" })).toBe(true);
	expect(reads({ sessionId: "s" })).toBe(false);
});
