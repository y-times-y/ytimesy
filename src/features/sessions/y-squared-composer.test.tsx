import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RenderAsHydrated } from "#/features/app/first-paint";
import { DEVICES_KEY } from "#/features/local-devices/use-computers";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";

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
const { chatPlacementKey } = await import(
	"#/features/local-devices/local-chat-place"
);

const LOCAL = "local/claude-code/claude-opus-5-5";
const CLOUD = "gpt-6.2-sol";

const computer = {
	id: "dev-1",
	name: "Studio Mac",
	online: true,
	remoteStarts: true,
	capabilities: {
		providers: ["claude-code", "codex"],
		folders: [{ name: "ytimesy", path: "/Users/me/ytimesy" }],
	},
};

function session(listedModelId: string): PublicCodexSession {
	return {
		snapshotAvailable: false,
		workspaceId: "w",
		agentSessionId: "y2-chat",
		connection: {
			status: "authenticated",
			provider: "codex",
			authMode: "chatgpt",
			planType: null,
			email: null,
		},
		models: [
			{ id: CLOUD, label: "GPT-6.2 Sol" },
			{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
		] as never,
		listedModelId,
		blockedListedModelIds: [],
		canSend: true,
		turnStatus: "idle",
		items: [],
	};
}

function render(kind: "computer" | "cloud") {
	const client = new QueryClient();
	client.setQueryData(DEVICES_KEY, { enabled: true, devices: [computer] });
	client.setQueryData(
		chatPlacementKey("y2-chat"),
		kind === "computer"
			? { place: "device", deviceId: "dev-1", folder: "/Users/me/ytimesy" }
			: { place: "cloud" },
	);
	return renderToStaticMarkup(
		<RenderAsHydrated.Provider value={true}>
			<QueryClientProvider client={client}>
				<SessionLauncher
					session={session(kind === "computer" ? LOCAL : CLOUD)}
					busy={false}
					harnessId={kind === "computer" ? "api" : "codex"}
					onHarnessIdChange={() => {}}
					onSend={() => undefined}
					onConnect={() => {}}
					onStop={() => {}}
					onOpenInspector={() => {}}
					projects={[]}
					selectedProject={undefined}
					onSelectProject={() => {}}
					branchless
				/>
			</QueryClientProvider>
		</RenderAsHydrated.Provider>,
	);
}

describe("a Y²'s composer", () => {
	it("a computer Y² shows its own local model, no cloud model and no place switch", () => {
		const html = render("computer");
		expect(html).toContain("Opus 5.5");
		expect(html).not.toContain("GPT-6.2 Sol");
		expect(html).not.toContain("GPT-6.1 Sol");
		expect(html).not.toContain("This computer");
		expect(html).not.toContain("Studio Mac");
		expect(html).not.toContain("Choose a folder");
		expect(html).not.toContain("/Users/me/ytimesy");
	});
	it("a cloud Y² shows cloud models and does not offer This computer", () => {
		const html = render("cloud");
		expect(html).toContain("GPT-6.2 Sol");
		expect(html).not.toContain("This computer");
		expect(html).not.toContain("Studio Mac");
	});
});
