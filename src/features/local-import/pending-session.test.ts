import { expect, it } from "vitest";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import { setPendingSession, takePendingSession } from "./pending-session";

const prepared: PreparedImportView = {
	importId: "i1",
	agent: "claude",
	title: "Fix it",
	messages: 4,
	folder: "/a",
	display: "~/a",
	folderGone: false,
	folderNote: null,
	leftOut: false,
	trimmed: false,
};

it("hands a chosen session to the composer once", () => {
	expect(takePendingSession()).toBeNull();
	setPendingSession(prepared);
	expect(takePendingSession()).toEqual(prepared);
	expect(takePendingSession()).toBeNull();
});
