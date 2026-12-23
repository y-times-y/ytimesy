import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	markedQueuedSend,
	type SessionItem,
	type UserMessageItem,
} from "#/domain/session-item";
import { SessionTimeline } from "./session-timeline";

/** The buttons a waiting message shows: only those that what holds it can take. */
const message = (extra: Partial<UserMessageItem> = {}) =>
	({
		kind: "userMessage",
		id: "m-1",
		text: "then the tests",
		queued: true,
		...extra,
	}) as SessionItem;

const buttons = (item: SessionItem) => {
	const markup = renderToStaticMarkup(
		<SessionTimeline
			{...({
				items: [item],
				turnStatus: "running",
				onRemoveQueued: () => undefined,
				onEditQueued: () => undefined,
				onSendQueued: () => undefined,
			} as unknown as Parameters<typeof SessionTimeline>[0])}
		/>,
	);
	return ["Edit", "Send", "Remove"].filter((name) =>
		markup.includes(`aria-label="${name} queued message"`),
	);
};

describe("a waiting message's buttons", () => {
	it("has all three in the cloud and in an app that takes them", () => {
		expect(buttons(message())).toEqual(["Edit", "Send", "Remove"]);
		expect(buttons(message({ onComputer: true, changeable: true }))).toEqual([
			"Edit",
			"Send",
			"Remove",
		]);
	});

	it("has only Remove when an older app holds it", () => {
		expect(buttons(message({ onComputer: true }))).toEqual(["Remove"]);
	});

	it("has none while it is on its way to a computer", () => {
		const [sent] = markedQueuedSend(
			[message({ queued: undefined })],
			"m-1",
			true,
		);
		expect(buttons(sent as SessionItem)).toEqual([]);
	});

	it("is not sent twice: Send goes once it was pressed", () => {
		expect(buttons(message({ released: true }))).toEqual(["Edit", "Remove"]);
	});
});
