import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AgentTaskActivity } from "#/domain/child-task-activity";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import { RenderAsHydrated } from "#/features/app/first-paint";

vi.mock("@tanstack/react-start", () => ({
	useServerFn: (fn: unknown) => fn,
	createServerFn: () => {
		const chain: Record<string, unknown> = {};
		for (const name of ["middleware", "inputValidator", "validator", "handler"])
			chain[name] = () => chain;
		return chain;
	},
}));

const { SessionLauncher } = await import("./session-launcher");

const helper = (
	status: "working" | "done",
	local = false,
): AgentTaskActivity => ({
	id: "h1",
	parentId: "chat",
	title: "Add the tests",
	label: "Task 1",
	depth: 0,
	status,
	prompt: "",
	placement: "shared",
	access: "read_write",
	summary: null,
	harnessId: "api",
	listedModelId: "m",
	createdAt: "2026-12-29T12:00:00Z",
	updatedAt: "2026-12-29T12:00:00Z",
	items: [],
	turnStatus: status === "working" ? "running" : "completed",
	subagent: { role: "writer" } as AgentTaskActivity["subagent"],
	...(local ? { local: true } : {}),
});

/** The composer's buttons beside the message box, by name. */
function buttons(turnStatus: SessionTurnStatus, tasks: AgentTaskActivity[]) {
	const html = renderToStaticMarkup(
		<RenderAsHydrated.Provider value={true}>
			<QueryClientProvider client={new QueryClient()}>
				<SessionLauncher
					session={{
						snapshotAvailable: false,
						workspaceId: "w",
						agentSessionId: "chat",
						connection: { status: "disconnected" },
						models: [],
						listedModelId: "m",
						blockedListedModelIds: [],
						canSend: true,
						turnStatus,
						items: [
							{ kind: "userMessage", id: "u1", text: "start two" },
							{ kind: "agentMessage", id: "a1", text: "Started." },
						] as unknown as SessionItem[],
					}}
					childTasks={tasks}
					busy={false}
					harnessId="api"
					onHarnessIdChange={() => {}}
					onSend={() => undefined}
					onConnect={() => {}}
					onStop={() => {}}
					onOpenInspector={() => {}}
					projects={[]}
					selectedProject={undefined}
					onSelectProject={() => {}}
				/>
			</QueryClientProvider>
		</RenderAsHydrated.Provider>,
	);
	return [...html.matchAll(/<button[^>]*class="session-send"[^>]*>/g)].map(
		([tag]) => tag.match(/aria-label="([^"]*)"/)?.[1],
	);
}

it("Main at rest while a cloud helper works: Stop reaches the helpers, with no Send over it", () => {
	// In a chat both buttons sit in one grid cell (session-composer.css, `send`):
	// the later one covers the other, so an empty box shows only Stop.
	expect(buttons("completed", [helper("working")])).toEqual(["Stop subagents"]);
});

it("a running Main keeps its own Stop", () => {
	expect(buttons("running", [helper("working")])).toEqual(["Stop"]);
});

it("no Stop once every helper is at rest, nor for a helper with its own Stop in the list", () => {
	expect(buttons("completed", [helper("done")])).toEqual(["Send"]);
	expect(buttons("completed", [helper("working", true)])).toEqual(["Send"]);
});
