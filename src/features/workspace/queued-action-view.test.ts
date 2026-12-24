import fs from "node:fs";
import { expect, it } from "vitest";

const source = fs.readFileSync(
	"src/features/workspace/workspace-home.tsx",
	"utf8",
);

/** The text between two markers of the page's source. */
function between(from: string, to: string) {
	const start = source.indexOf(from);
	expect(start, from).toBeGreaterThan(-1);
	const end = source.indexOf(to, start);
	expect(end, to).toBeGreaterThan(start);
	return source.slice(start, end);
}

// The rule itself and the state transition are in src/domain/action-answer.test.ts;
// these hold the page to it: an answer to a waiting message's Remove, Edit or Send
// is never applied straight over the open chat.
it("Remove, Edit and Send on a waiting message settle the server's answer through the rule", () => {
	const remove = between(
		"function removeQueuedMessage(",
		"function editQueuedMessage(",
	);
	const edit = between("function editQueuedMessage(", "const storedHeld =");
	const send = between(
		"onSendQueued={(messageId, text) => {",
		"onOpenInspector=",
	);
	for (const body of [remove, edit, send]) {
		expect(body).toMatch(/applyActionAnswer\(epoch, chatId, next\)/);
		expect(body).not.toMatch(/applySessionView\(/);
	}
});

it("the rule reads the chat again instead of applying a view that is not the open chat's", () => {
	const rule = between(
		"function applyActionAnswer(",
		"function removeQueuedMessage(",
	);
	expect(rule).toMatch(
		/settleActionAnswer\(\{\s*openChatId: chatId,\s*answer: next,/,
	);
	expect(rule).toMatch(
		/reread: \(\) => \{\s*if \(epoch === sessionEpoch\.current\) refetchOpenSession\.current\(\);/,
	);
});

it("a message in this computer's own queue is taken back there, before the server is asked", () => {
	const remove = between(
		"function removeQueuedMessage(",
		"function editQueuedMessage(",
	);
	expect(
		remove.indexOf("removeQueuedOnThisComputer(chatId, messageId)"),
	).toBeGreaterThan(-1);
	expect(remove.indexOf("removeQueuedOnThisComputer(")).toBeLessThan(
		remove.indexOf("removeQueued({"),
	);
});

it("a removed waiting message is remembered before any read lands, and forgotten when the Remove failed", () => {
	const remove = between(
		"function removeQueuedMessage(",
		"function editQueuedMessage(",
	);
	const remembered = remove.indexOf("removedQueued.current.add(messageId)");
	expect(remembered).toBeGreaterThan(-1);
	expect(remembered).toBeLessThan(remove.indexOf("setSession("));
	expect(remove.slice(remove.indexOf(".catch("))).toContain(
		"removedQueued.current.delete(messageId)",
	);
	expect(source).toContain("removed: removedQueued.current,");
});

it("the chat view sits inside its own error boundary and the blank-chat check runs", () => {
	expect(source).toMatch(
		/<GuardedSessionLauncher\s+chatKey=\{activeSessionId \?\? "new-session"\}/,
	);
	expect(source).toMatch(/createBlankChatWatch\(\)/);
	expect(source).toMatch(/reportBlankChat\(/);
});
