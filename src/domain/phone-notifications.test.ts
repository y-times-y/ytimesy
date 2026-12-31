import { describe, expect, it } from "vitest";
import {
	type EndedThread,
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
