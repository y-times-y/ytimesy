import { expect, it } from "vitest";
import { backgroundCommandNoticeMessage } from "./background-command";
import { withLocalRunning } from "./local-chat-reads";
import type { MessageSender, SessionItem } from "./session-item";
import { shownWorkingSince } from "./sidebar-chat-status";
import { continuesStretch } from "./work-stretch";

const opening = (text: string, sentBy?: MessageSender) =>
	({ kind: "userMessage", id: "u", text, sentBy }) as unknown as SessionItem;
const goesOn = (over: Partial<Parameters<typeof continuesStretch>[0]>) =>
	continuesStretch({
		lastTurn: "completed",
		opening: opening("And now?", "person"),
		helperRuns: false,
		queued: false,
		...over,
	});
const exit = backgroundCommandNoticeMessage([
	{
		id: "c1",
		label: "npm test",
		startedAt: 0,
		endedAt: 60_000,
		exitCode: 0,
		outputPath: "/tmp/out",
		lastLines: "ok",
	},
]);

it("goes on for a helper's report, a command's end, a running helper and a waiting message", () => {
	expect(goesOn({ opening: opening("done", "helper") })).toBe(true);
	expect(goesOn({ opening: opening(exit, "wake") })).toBe(true);
	expect(goesOn({ helperRuns: true })).toBe(true);
	expect(goesOn({ queued: true })).toBe(true);
	expect(goesOn({ queued: true, lastTurn: "cancelled" })).toBe(true);
});

it("begins again for a new question, a timer, and after a stop or a failure", () => {
	expect(goesOn({})).toBe(false);
	expect(goesOn({ opening: opening("Your timer fired.", "wake") })).toBe(false);
	for (const lastTurn of ["cancelled", "failed", "interrupted", null])
		expect(goesOn({ lastTurn, helperRuns: true }), String(lastTurn)).toBe(
			false,
		);
});

it("shows the stretch, and the present turn where only that is known", () => {
	expect(shownWorkingSince({ workedSince: "a", workingSince: "b" })).toBe("a");
	expect(shownWorkingSince({ workingSince: "b" })).toBe("b");
	expect(shownWorkingSince({})).toBeNull();
});

it("a computer's own start wins over the server's, also when both say it runs", () => {
	const entry = {
		id: "c",
		title: "t",
		state: "running",
		updatedAt: 0,
		itemsRev: 0,
		complete: true,
		workedSince: 1_000,
	};
	const at = new Date(1_000).toISOString();
	for (const turnStatus of ["running", "completed"]) {
		const [chat] = withLocalRunning([{ id: "c", turnStatus }], [entry]);
		expect(chat).toMatchObject({ turnStatus: "running", workedSince: at });
	}
	const same = [{ id: "c", turnStatus: "running", workedSince: at }];
	expect(withLocalRunning(same, [entry])).toBe(same);
});
