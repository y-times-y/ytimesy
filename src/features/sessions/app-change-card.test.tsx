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
		kind: "dynamicToolCall",
		id: SessionItemId("w2"),
		tool: "app_customize",
		input: JSON.stringify({
			action: "write",
			path: "mods/theme/mod.json",
			content: "{}",
		}),
		output: JSON.stringify({
			changed: true,
			action: "write",
			path: "mods/theme/mod.json",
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

it("shows each change as a line, and Keep and Undo once the turn has finished", () => {
	const running = renderToStaticMarkup(
		<SessionTimeline items={items} turnStatus="running" />,
	);
	expect(running).toContain("Changed the app: styles/mario.css");
	expect(running).not.toContain('data-app-change="undo"');
	expect(running).not.toContain('data-app-change="keep"');

	const done = renderToStaticMarkup(
		<SessionTimeline items={items} turnStatus="completed" />,
	);
	expect(done).toContain('data-kind="app-change"');
	expect(done).toContain("Changed the app: styles/mario.css");
	expect(done.match(/data-app-change="undo"/g)).toHaveLength(1);
	expect(done.match(/data-app-change="keep"/g)).toHaveLength(1);
	// Reading the guide is ordinary work, not a card.
	expect(done.match(/data-kind="app-change"/g)?.length).toBe(2);
});
