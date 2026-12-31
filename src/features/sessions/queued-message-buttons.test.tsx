import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	markedQueuedSend,
	type SessionItem,
	type UserMessageItem,
} from "#/domain/session-item";
import { QueuedTray } from "./queued-tray";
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
		<QueuedTray
			items={[item]}
			onRemove={() => undefined}
			onEdit={() => undefined}
			onSend={() => undefined}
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

describe("where a waiting message shows", () => {
	it("on the message box, and not in the chat too", () => {
		const items = [message()];
		expect(renderToStaticMarkup(<QueuedTray items={items} />)).toContain(
			"then the tests",
		);
		expect(
			renderToStaticMarkup(
				<SessionTimeline items={items} turnStatus="running" />,
			),
		).not.toContain("then the tests");
	});

	it("a Super agent's says who sent it, waiting and once read, and is not the person's to edit", () => {
		const waiting = message({ sentBy: "super-agent" });
		expect(buttons(waiting)).toEqual(["Send", "Remove"]);
		expect(renderToStaticMarkup(<QueuedTray items={[waiting]} />)).toContain(
			"Super agent",
		);
		const read = message({ sentBy: "super-agent", queued: undefined });
		expect(
			renderToStaticMarkup(
				<SessionTimeline items={[read]} turnStatus="running" />,
			),
		).toContain("Super agent");
	});

	it("nothing is drawn when nothing waits", () => {
		const sent = message({ queued: undefined });
		expect(renderToStaticMarkup(<QueuedTray items={[sent]} />)).toBe("");
	});

	it("says it is being sent, or stopping, in place of the button's words", () => {
		const said = (item: SessionItem, stopping = false) =>
			renderToStaticMarkup(
				<QueuedTray
					items={[item]}
					stopping={stopping}
					onSend={() => undefined}
				/>,
			);
		expect(said(message())).toContain("Queued in this chat");
		expect(said(message({ released: true }))).toContain("Sending now");
		expect(said(message(), true)).toContain("Stopping…");
		expect(said(message({ heldForSetup: true }))).toContain(
			"Waiting for setup",
		);
	});

	it("names the files of a message without words", () => {
		const files = [
			{ id: "f", name: "screen.png", mediaType: "image/png", size: 10 },
		] as unknown as UserMessageItem["attachments"];
		expect(
			renderToStaticMarkup(
				<QueuedTray items={[message({ text: "", attachments: files })]} />,
			),
		).toContain("screen.png");
	});
});
