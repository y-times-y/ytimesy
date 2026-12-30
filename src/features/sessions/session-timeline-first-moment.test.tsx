import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { childTaskEventQueueText } from "#/domain/child-task-activity";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import { SessionTimeline } from "./session-timeline";

const sent = {
	kind: "userMessage",
	id: SessionItemId("u1"),
	text: "Fix the build",
} as const;

it("shows the sent message and Working on it in the reply's place before any reply", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline items={[sent]} turnStatus="running" />,
	);
	expect(html).toContain("Fix the build");
	// The reply's row comes next, sized as the reply's first line.
	expect(html).toMatch(
		/<li [^>]*data-kind="working" data-follows="userMessage"[^>]*><p class="session-working session-shimmer" role="status">Working on it…<\/p>/,
	);
});

it("replaces Working on it with the reply's first words", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline
			items={[
				sent,
				{
					kind: "agentMessage",
					id: SessionItemId("a1"),
					text: "Looking",
					streaming: true,
				},
			]}
			turnStatus="running"
		/>,
	);
	expect(html).not.toContain('data-kind="working"');
	expect(html).toMatch(
		/data-kind="agentMessage"[^>]*data-follows="userMessage"/,
	);
});

it("keeps Thinking after a completed step instead of restarting the first-activity timer", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline
			items={[
				sent,
				{
					kind: "commandExecution",
					id: SessionItemId("step-9"),
					command: "pwd",
					cwd: null,
					status: "completed",
					output: "/repo",
					exitCode: 0,
				},
			]}
			turnStatus="running"
		/>,
	);
	expect(html).toContain("Thinking");
	expect(html).not.toContain("Working on it…");
});

it("waits for a public response even when an internal message was filtered out", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline
			items={[
				sent,
				{
					kind: "agentMessage",
					id: SessionItemId("internal-42"),
					text: childTaskEventQueueText("42"),
				},
			]}
			turnStatus="running"
		/>,
	);
	expect(html).toMatch(/role="status">Working on it…/);
});

it("does not show progress when the turn is idle", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline items={[sent]} turnStatus="idle" />,
	);
	expect(html).not.toContain("Working on it…");
});

it("shows a queued message as stopping until the stopped turn settles", () => {
	const queued = {
		kind: "userMessage",
		id: SessionItemId("u2"),
		text: "Then run the tests",
		queued: true,
	} as const;
	const render = (stopping: boolean) =>
		renderToStaticMarkup(
			<SessionTimeline
				items={[sent, queued]}
				turnStatus="idle"
				stopping={stopping}
			/>,
		);
	expect(render(false)).toContain("Queued in this chat");
	expect(render(true)).toContain("Stopping…");
	expect(render(true)).not.toContain("Queued in this chat");
});

it("names the workspace while the server is still preparing it", () => {
	const html = renderToStaticMarkup(
		<SessionTimeline
			items={[sent]}
			turnStatus="running"
			turnPhase="workspace"
		/>,
	);
	expect(html).toMatch(/role="status">Preparing your workspace…<\/p>/);
});

it("says that the chat's machine is waking, also under a command that waits for it", () => {
	const command = {
		kind: "dynamicToolCall",
		id: SessionItemId("c1"),
		tool: "bash",
		status: "inProgress",
		arguments: { command: "git status" },
	} as unknown as SessionItem;
	const render = (
		items: SessionItem[],
		turnStatus: "running" | "completed" = "running",
	) =>
		renderToStaticMarkup(
			<SessionTimeline
				items={items}
				turnStatus={turnStatus}
				turnPhase="waking"
			/>,
		);
	const said = /role="status">Waking this chat&#x27;s machine…<\/p>/;
	expect(render([sent])).toMatch(said);
	expect(render([sent, command])).toMatch(said);
	expect(render([sent, command], "completed")).not.toMatch(said);
});

it("never shows a Super agent's wake waiting behind its answer as a queued message", () => {
	const wake = {
		kind: "userMessage",
		id: SessionItemId("w1"),
		text: `${childTaskEventQueueText("y2:1")}\nSomething changed in this project's threads.\n- "Write the release notes" finished its turn.`,
		queued: true,
	} as const;
	const html = renderToStaticMarkup(
		<SessionTimeline items={[sent, wake]} turnStatus="running" />,
	);
	expect(html).not.toContain("Something changed");
	expect(html).not.toContain("Queued in this chat");
});

it("says that the connection dropped in the place of Thinking", () => {
	const html = (cloud: boolean) =>
		renderToStaticMarkup(
			<SessionTimeline
				items={[
					sent,
					{
						kind: "reasoning",
						id: SessionItemId("t:step"),
						summaries: [],
						step: {
							doing: "retrying",
							why: "connection",
							startedAt: 0,
							...(cloud ? { cloud: true as const } : {}),
						},
					},
				]}
				turnStatus="running"
			/>,
		);
	expect(html(false)).toContain(">Connection dropped, retrying<");
	expect(html(true)).toContain(">Connection to Claude dropped, retrying<");
	expect(html(false)).not.toContain("Thinking");
	expect(html(false)).not.toContain("Working on it");
});

it("keeps a list of edited files folded until it is opened", () => {
	const change = (path: string) => ({
		path,
		change: "modified" as const,
		additions: 3,
		deletions: 1,
	});
	const html = renderToStaticMarkup(
		<SessionTimeline
			items={[
				sent,
				{
					kind: "fileChange",
					id: SessionItemId("files"),
					status: "completed",
					changes: [change("src/a.ts"), change("src/b.ts")],
				},
			]}
			turnStatus="idle"
		/>,
	);
	expect(html).toContain("Edited 2 files");
	expect(html).toMatch(/<details[^>]*data-kind="fileChange"/);
	expect(html).not.toMatch(/<details[^>]*data-kind="fileChange"[^>]* open/);
});
