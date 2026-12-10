import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
	useServerFn: (fn: unknown) => fn,
	createServerFn: () => ({}),
}));
vi.mock("../auth/legal-acceptance.fn", () => ({
	getLegalAcceptanceFn: vi.fn(),
	acceptLegalTermsFn: vi.fn(),
}));
vi.mock("../workspace/training-consent.fn", () => ({
	saveTrainingConsentFn: vi.fn(),
	readTrainingPromptFn: vi.fn(),
	dismissTrainingPromptFn: vi.fn(),
}));
vi.mock("../sessions/chatgpt-sign-in", () => ({
	ChatgptSignIn: () => <button type="button">Sign in with ChatGPT</button>,
}));
vi.mock("../sessions/xai-subscription-sign-in", () => ({
	XaiSubscriptionSignIn: () => <button type="button">Sign in with xAI</button>,
}));
vi.mock("../sessions/claude-subscription.fn", () => ({
	getClaudeSubscription: vi.fn(),
	saveClaudeSubscriptionFn: vi.fn(),
	disconnectClaudeSubscriptionFn: vi.fn(),
}));
vi.mock("../sessions/codex-session.fn", () => ({
	pollCodexLogin: vi.fn(),
	startChatgptSignIn: vi.fn(),
}));
vi.mock("../sessions/model-connections.fn", () => ({
	getModelConnections: vi.fn(),
}));
vi.mock("../sessions/model-connections", () => ({
	ModelConnections: () => null,
}));
vi.mock("../projects/github-connection-notice", () => ({
	useGithubConnectionNotice: () => [null],
}));
vi.mock("../local-import/local-import.fn", () => ({
	createLocalImportFn: vi.fn(),
	localImportStatusFn: vi.fn(),
	cancelLocalImportFn: vi.fn(),
}));

vi.mock("./setup-state.fn", () => ({ getSetupState: vi.fn() }));
vi.mock("../auth/client", () => ({
	authClient: { useSession: () => ({ data: null }) },
}));

import type { SessionScan } from "#/domain/agent-session-counts";
import { IDLE_IMPORT } from "#/domain/session-import-view";
import { setupProgress } from "#/domain/setup-steps";
import {
	SetupChecklistBar,
	SetupChecklistView,
	SetupSlotFrame,
	sessionsStepOffered,
} from "./setup-checklist";

function render(options: {
	githubConnected?: boolean;
	modelReady?: boolean;
	claude?: boolean;
	grok?: boolean;
	repositoryCount?: number | null;
	sessionsSkipped?: boolean;
	open?: "github" | "model" | "sessions" | null;
	sessions?: SessionScan;
	sessionsOffered?: boolean;
}) {
	const state = {
		githubConnected: options.githubConnected ?? false,
		modelReady: options.modelReady ?? false,
		...(options.claude ? { claudeSubscription: true } : {}),
		...(options.grok ? { xaiSubscription: true } : {}),
	};
	const progress = setupProgress({
		state,
		repositoryCount: options.repositoryCount ?? null,
		sessionsSkipped: options.sessionsSkipped ?? false,
		sessionsOffered: options.sessionsOffered ?? false,
	});
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<SetupChecklistView
				progress={progress}
				state={state}
				installationUrl="https://github.com/apps/ytimesy/installations/new"
				repositoriesLoading={false}
				open={options.open ?? null}
				onToggle={() => {}}
				onHide={() => {}}
				onModelDone={() => {}}
				{...(options.sessions
					? {
							sessions: {
								scan: options.sessions,
								status: IDLE_IMPORT,
								onImport: () => {},
								onCancel: () => {},
								onChoose: () => {},
								onSkip: () => {},
							},
						}
					: {})}
			/>
		</QueryClientProvider>,
	);
}

it("asks for the one missing thing: connect GitHub first, with a button that does it", () => {
	const html = render({});
	expect(html).toContain("Connect GitHub");
	expect(html).toContain(">Connect<");
	expect(html).toContain(">Hide<");
	// One row: no step counter, no progress bar, no import step.
	expect(html).not.toContain("Step 1 of");
	expect(html).not.toContain("progressbar");
	expect(html).not.toContain("Bring your agent sessions");
	expect(html).not.toContain("Sign in with GitHub");
});

it("signed in but the app reaches no repository: one Install link, not a second Connect", () => {
	const html = render({ githubConnected: true, repositoryCount: 0 });
	expect(html).toContain("Install the ytimesy app");
	expect(html).toContain(
		'href="https://github.com/apps/ytimesy/installations/new"',
	);
	expect(html).not.toContain(">Connect<");
	expect(html).not.toContain("Connect GitHub");
});

it("moves on to a model once GitHub is done", () => {
	const html = render({ githubConnected: true, repositoryCount: 2 });
	expect(html).toContain("Choose a model");
	expect(html).toContain(">Choose<");
	expect(html).not.toContain("Connect GitHub");
	expect(html).not.toContain("Install the ytimesy app");
});

it("opens the model choice in place", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		open: "model",
	});
	expect(html).toContain("Sign in with ChatGPT");
	expect(html).toContain('aria-expanded="true"');
});

it("shows nothing once GitHub and a model are done", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		modelReady: true,
	});
	expect(html).toBe("");
});

it("offers ChatGPT, Claude and Grok subscriptions and an API key when they are on", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		open: "model",
		claude: true,
		grok: true,
	});
	for (const name of [
		"ChatGPT subscription",
		"Claude subscription",
		"Grok subscription",
		"API key",
	])
		expect(html).toContain(name);
	expect(html).toContain("Nothing falls back to paid inference.");
});

it("leaves Claude and Grok out while their switches are off", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		open: "model",
	});
	expect(html).toContain("ChatGPT subscription");
	expect(html).not.toContain("Claude subscription");
	expect(html).not.toContain("Grok subscription");
});

it("folds into one line that says what is left and can be opened again", () => {
	const progress = setupProgress({
		state: { githubConnected: true, modelReady: false },
		repositoryCount: 1,
		sessionsSkipped: false,
	});
	const html = renderToStaticMarkup(
		<SetupChecklistBar progress={progress} onShow={() => {}} />,
	);
	expect(html).toContain("Finish setup");
	// Names the step that is left, so the count is never a second step nobody can see.
	expect(html).toContain("Choose a model");
	expect(html).toContain("Step 2 of 2");
	expect(html).not.toContain("done");
	expect(html).toContain('aria-label="Show the setup steps"');
	expect(html).toContain('aria-valuenow="1"');
});

it("has no row for pairing this computer: the desktop app pairs by itself", () => {
	const html = render({});
	expect(html).not.toContain("Run chats on this computer");
	expect(html).not.toContain("setup-desktop-row");
});

it("holds its place before its answers arrive: invisible row and folded-line stand-ins, one script", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<SetupSlotFrame hydrated={false} waiting>
				{null}
			</SetupSlotFrame>
		</QueryClientProvider>,
	);
	expect(html).toContain('class="setup-slot" data-slot="row"');
	// Both stand-ins are hidden from people and tools, and carry the flat row's text.
	expect(html).toContain('data-standin="row"');
	expect(html).toContain('data-standin="bar"');
	expect(html.match(/aria-hidden="true"/g)?.length).toBeGreaterThanOrEqual(2);
	expect(html).toContain("Connect GitHub");
	expect(html).toContain("<script>");
});

it("shows the real content, not stand-ins, once the answers are in, and drops the script after hydration", () => {
	const html = renderToStaticMarkup(
		<SetupSlotFrame hydrated waiting={false}>
			<p>content</p>
		</SetupSlotFrame>,
	);
	expect(html).toContain("<p>content</p>");
	expect(html).not.toContain("setup-standin");
	expect(html).not.toContain("<script");
});

describe("the coding sessions step (desktop)", () => {
	const done = { githubConnected: true, repositoryCount: 1, modelReady: true };
	const row = (agent: "claude" | "codex" | "grok", n: number) => ({
		agent,
		id: `${agent}-${n}`.padEnd(24, "0"),
		title: "t",
		folder: "/a",
		display: "~/a",
		branch: null,
		messages: 3,
		updatedAt: 1,
	});
	const ready = (sessions: ReturnType<typeof row>[]): SessionScan => ({
		kind: "ready",
		answer: { sessions, problems: [], withoutFolder: 0, truncated: false },
	});
	const many = ready([
		...Array.from({ length: 100 }, (_, n) => row("claude", n)),
		...Array.from({ length: 28 }, (_, n) => row("codex", n)),
	]);

	it("is a modal that mounts on the client only: the server HTML has no card and no other row in its place", () => {
		const html = render({ sessionsOffered: true, sessions: many });
		expect(html).toBe("");
		expect(html).not.toContain("Sessions detected");
		expect(html).not.toContain("Connect GitHub");
	});
	it("comes first: before GitHub and a model are done", () => {
		expect(
			render({ githubConnected: false, sessionsOffered: true, sessions: many }),
		).toBe("");
	});
	it("after a skip the GitHub row comes back", () => {
		const html = render({
			sessionsOffered: true,
			sessionsSkipped: true,
			sessions: many,
		});
		expect(html).toContain("Connect GitHub");
	});
	it("is not shown when nothing was found, or after a skip", () => {
		expect(render({ ...done })).toBe("");
		expect(
			render({ ...done, sessionsOffered: true, sessionsSkipped: true }),
		).toBe("");
	});
});

describe("the coding sessions step while a session is being continued", () => {
	it("is not offered: a session chosen in Settings or the folder chip must not leave a modal over the composer", () => {
		const base = {
			hasSessionImport: true,
			supported: true,
			hasSessionsToBring: true,
			importRunning: false,
		};
		expect(sessionsStepOffered({ ...base, continuing: false })).toBe(true);
		expect(sessionsStepOffered({ ...base, continuing: true })).toBe(false);
		expect(
			sessionsStepOffered({ ...base, continuing: true, importRunning: true }),
		).toBe(false);
	});
});
