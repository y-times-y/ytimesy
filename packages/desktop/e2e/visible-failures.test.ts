import { expect, test } from "vitest";
import { FAILURE_RECORDER, unexpectedFailures } from "./web";

const seen = [
	{ kind: "failed-commandExecution", text: "npm test  Failed" },
	{ kind: "error-message", text: "The model could not be reached. Retry." },
	{ kind: "failed-commandExecution", text: "npm test  Failed" },
	{ kind: "failed-agentCall", text: "Read the readme  Failed" },
];

test("every failure the person saw fails the journey, each once", () => {
	expect(unexpectedFailures(seen, [])).toEqual([
		"failed-commandExecution: npm test  Failed",
		"error-message: The model could not be reached. Retry.",
		"failed-agentCall: Read the readme  Failed",
	]);
});

test("a failure the journey declares expected (kind and words) does not", () => {
	expect(
		unexpectedFailures(seen, [/^failed-commandExecution: npm test/]),
	).toEqual([
		"error-message: The model could not be reached. Retry.",
		"failed-agentCall: Read the readme  Failed",
	]);
	expect(unexpectedFailures(seen, [/could not be reached/, /Failed/])).toEqual(
		[],
	);
});

test("the page's recorder looks for failed tool calls, error messages, failed helpers and error screens", () => {
	for (const selector of [
		'.session-activity[data-status="failed"]',
		'[data-kind="error"]',
		'.helper-line[data-status="failed"]',
		'.agent-row[data-status="failed"]',
		"[data-route-error]",
		"[data-chat-recover]",
	])
		expect(FAILURE_RECORDER).toContain(selector);
	// A failure that leaves the page again (a row replaced, a retry) is still counted.
	expect(FAILURE_RECORDER).toContain("MutationObserver");
	expect(FAILURE_RECORDER).toContain("attributeFilter");
});
