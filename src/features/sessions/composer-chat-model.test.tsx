import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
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
const { forgetChatModelChoices, noteChatModelChoice } = await import(
	"./chat-model-choices"
);

const OPUS = "local/claude-code/claude-opus-5-5";
const SONNET = "local/claude-code/claude-sonnet-5-5";

const computer = {
	id: "dev-1",
	name: "Studio Mac",
	online: true,
	remoteStarts: true,
	capabilities: {
		providers: ["claude-code"],
		folders: [{ name: "ytimesy", path: "/Users/me/ytimesy" }],
	},
};

const sent = [
	{ kind: "userMessage", id: "u1", text: "hello" },
	{ kind: "agentMessage", id: "a1", text: "Hello there" },
] as unknown as SessionItem[];

function session(chatId: string, listedModelId: string): PublicCodexSession {
	return {
		snapshotAvailable: false,
		workspaceId: "w",
		agentSessionId: chatId,
		connection: { status: "disconnected" },
		models: [],
		listedModelId,
		blockedListedModelIds: [],
		canSend: true,
		turnStatus: "idle",
		items: sent,
	};
}

/** The composer's model button for the open chat, as the page draws it. */
function modelButton(chatId: string, listedModelId: string) {
	const client = new QueryClient();
	client.setQueryData(DEVICES_KEY, { enabled: true, devices: [computer] });
	client.setQueryData(chatPlacementKey(chatId), {
		place: "device",
		deviceId: "dev-1",
		folder: "/Users/me/ytimesy",
	});
	const html = renderToStaticMarkup(
		<QueryClientProvider client={client}>
			<SessionLauncher
				session={session(chatId, listedModelId)}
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
		</QueryClientProvider>,
	);
	const button = html.match(
		/<button[^>]*id="session-harness-select"[^>]*>(.*?)<\/button>/s,
	);
	return (button?.[1] ?? "").replace(/<[^>]+>/g, " ");
}

describe("the composer's model across a thread switch", () => {
	beforeEach(() => forgetChatModelChoices());

	it("a chat opens on the model it was sent on in this page, even while its view still names another", () => {
		// Chat A was sent on Opus here; the view read right after still names the model
		// another chat left in the page.
		noteChatModelChoice("chat-a", "api", OPUS);
		expect(modelButton("chat-a", SONNET)).toContain("Opus");
	});

	it("a chat opens on its own model, never the one chosen in the chat open before it", () => {
		noteChatModelChoice("chat-a", "api", OPUS);
		expect(modelButton("chat-b", SONNET)).toContain("Sonnet");
		expect(modelButton("chat-b", SONNET)).not.toContain("Opus");
	});
});
