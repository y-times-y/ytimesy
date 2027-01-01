import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MachineSizeId } from "#/domain/machine-size";
import type { Project } from "#/domain/projects";
import type { SessionItem } from "#/domain/session-item";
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

const asked = [
	{ kind: "userMessage", id: "u1", text: "hello" },
] as unknown as SessionItem[];

/** What the composer's machine button says, on the page's first paint. */
function machineButton(
	shown: {
		size?: MachineSizeId | null;
		project?: MachineSizeId;
		items?: SessionItem[];
		model?: string;
		branchless?: boolean;
		without?: boolean;
	},
	hydrated = false,
) {
	const project = {
		id: "p",
		fullName: "acme/web",
		branch: "main",
		repositoryId: 1,
		installationId: 1,
		machineSize: shown.project,
	} as unknown as Project;
	const html = renderToStaticMarkup(
		<RenderAsHydrated.Provider value={hydrated}>
			<QueryClientProvider client={new QueryClient()}>
				<SessionLauncher
					session={{
						snapshotAvailable: false,
						workspaceId: "w",
						agentSessionId: "chat",
						connection: { status: "disconnected" },
						models: [],
						listedModelId: shown.model ?? "gpt",
						blockedListedModelIds: [],
						canSend: true,
						turnStatus: "idle",
						items: shown.items ?? [],
					}}
					busy={false}
					harnessId="api"
					onHarnessIdChange={() => {}}
					onSend={() => undefined}
					onConnect={() => {}}
					onStop={() => {}}
					onOpenInspector={() => {}}
					projects={[project]}
					selectedProject={project}
					onSelectProject={() => {}}
					branchless={shown.branchless}
					machine={
						shown.without
							? undefined
							: { size: shown.size ?? null, onResize: async () => {} }
					}
				/>
			</QueryClientProvider>
		</RenderAsHydrated.Provider>,
	);
	return html.match(/aria-label="Machine size: ([^"]*)"/)?.[1] ?? null;
}

describe("the composer's machine size", () => {
	it("is the thread's own, else its project's, else medium, from the first paint", () => {
		expect(machineButton({})).toBe("Medium, 4 CPUs · 8 GB");
		expect(machineButton({ project: "large" })).toBe("Large, 4 CPUs · 16 GB");
		for (const hydrated of [false, true])
			expect(
				machineButton(
					{ project: "large", size: "extra-large", items: asked },
					hydrated,
				),
			).toBe("Ultra, 8 CPUs · 16 GB");
	});

	it("is not shown where a thread has no machine in the cloud", () => {
		expect(machineButton({ without: true })).toBeNull();
		expect(machineButton({ branchless: true })).toBeNull();
		expect(
			machineButton({
				items: asked,
				model: "local/claude-code/claude-opus-5-5",
			}),
		).toBeNull();
	});
});
