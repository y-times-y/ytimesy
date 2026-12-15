import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import { SessionTimeline } from "./session-timeline";

const items: SessionItem[] = [
	{
		kind: "userMessage",
		id: SessionItemId("u1"),
		text: "Make ytimesy's background Mario-style",
	},
	{
		kind: "dynamicToolCall",
		id: SessionItemId("g1"),
		tool: "app_customize",
		input: JSON.stringify({ action: "guide" }),
		output: "# Customize ytimesy",
		status: "completed",
	},
	{
		kind: "dynamicToolCall",
		id: SessionItemId("w1"),
		tool: "app_customize",
		input: JSON.stringify({
			action: "write",
			path: "styles/mario.css",
			content: ":root {}",
		}),
		output: JSON.stringify({
			changed: true,
			action: "write",
			path: "styles/mario.css",
			before: "abc1234",
			safeMode: false,
		}),
		status: "completed",
	},
	{
		kind: "agentMessage",
		id: SessionItemId("a1"),
		text: "The background is Mario-style now.",
	},
];

it("shows a chat's change to the app as one line with Undo and Keep, in view after the turn's work folds away", () => {
	for (const turnStatus of ["running", "completed"] as const) {
		const html = renderToStaticMarkup(
			<SessionTimeline items={items} turnStatus={turnStatus} />,
		);
		expect(html).toContain('data-kind="app-change"');
		expect(html).toContain("Changed the app: styles/mario.css");
		// The buttons are in the markup from the first paint; CSS shows them in the desktop app only.
		expect(html).toContain('data-app-change="undo"');
		expect(html).toContain('data-app-change="keep"');
		// Reading the guide is ordinary work, not a card.
		expect(html.match(/data-kind="app-change"/g)?.length).toBe(1);
	}
});
