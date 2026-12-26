import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { SessionItem } from "#/domain/session-item";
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

function session(
	chatId: string,
	listedModelId: string,
	items: SessionItem[] = sent,
): PublicCodexSession {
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
		items,
	};
}

/** The composer's model button for the open chat, as the page draws it. */
function modelButton(
	chatId: string,
	listedModelId: string,
	items: SessionItem[] = sent,
) {
	const client = new QueryClient();
	client.setQueryData(DEVICES_KEY, { enabled: true, devices: [computer] });
	client.setQueryData(chatPlacementKey(chatId), {
		place: "device",
		deviceId: "dev-1",
		folder: "/Users/me/ytimesy",
	});
	const html = renderToStaticMarkup(
		<RenderAsHydrated.Provider value={true}>
			<QueryClientProvider client={client}>
				<SessionLauncher
					session={session(chatId, listedModelId, items)}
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

describe("the agent changed its own model", () => {
	beforeEach(() => forgetChatModelChoices());
	const changed = [
		...sent,
		{
			kind: "notice",
			id: "c1",
			message: "Model changed to Claude Opus by the agent",
			modelChange: {
				modelId: OPUS,
				harness: "api",
				label: "Claude Opus",
				at: 100,
			},
		},
	] as unknown as SessionItem[];

	it("the first paint is on its model, over what this page last sent on", () => {
		noteChatModelChoice("chat-a", "api", SONNET, 50);
		expect(modelButton("chat-a", SONNET, changed)).toContain("Opus");
	});

	it("a model the person picked after it stays", () => {
		noteChatModelChoice("chat-a", "api", SONNET, 200);
		expect(modelButton("chat-a", OPUS, changed)).toContain("Sonnet");
	});
});

/** The place controls an open page draws above its message box. */
function placeRows(items: SessionItem[], place: "cloud" | "device") {
	const client = new QueryClient();
	client.setQueryData(DEVICES_KEY, { enabled: true, devices: [computer] });
	client.setQueryData(
		chatPlacementKey("chat-place"),
		place === "cloud"
			? { place }
			: { place, deviceId: "dev-1", folder: "/Users/me/ytimesy" },
	);
	const html = renderToStaticMarkup(
		<RenderAsHydrated.Provider value={true}>
			<QueryClientProvider client={client}>
				<SessionLauncher
					session={{ ...session("chat-place", OPUS), items }}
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
	return {
		picker: html.includes('data-kind="where-it-runs"'),
		toggle: html.includes('data-kind="chat-place"'),
	};
}

describe("where a chat runs is asked in one place", () => {
	it.each(["cloud", "device"] as const)(
		"a chat with no message shows only the new-chat picker, even once its place (%s) is known",
		(place) => {
			expect(placeRows([], place)).toEqual({ picker: true, toggle: false });
		},
	);

	it.each(["cloud", "device"] as const)(
		"a chat with messages (%s) shows only the toggle",
		(place) => {
			expect(placeRows(sent, place)).toEqual({ picker: false, toggle: true });
		},
	);
});

describe("the composer's first render", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	/** An open computer chat whose place is not read yet, as the server and a first client render draw it. */
	function firstRender(opening: boolean) {
		return renderToStaticMarkup(
			<QueryClientProvider client={new QueryClient()}>
				<SessionLauncher
					session={session("chat-first", OPUS)}
					busy={false}
					opening={opening}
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
	}

	it.each([false, true])(
		"is the server's HTML in the desktop app too (opening: %s): anything else makes React rebuild the page",
		(opening) => {
			const server = firstRender(opening);
			vi.stubGlobal("window", {
				ytimesyDesktop: { version: 1000, local: {}, computer: {} },
			});
			expect(desktopBridge(), "the app's bridge is there").not.toBeNull();
			expect(firstRender(opening)).toBe(server);
		},
	);
});
