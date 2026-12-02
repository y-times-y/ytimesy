import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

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

import { setupProgress } from "#/domain/setup-steps";
import { SetupChecklistBar, SetupChecklistView } from "./setup-checklist";

function render(options: {
	githubConnected?: boolean;
	modelReady?: boolean;
	claude?: boolean;
	grok?: boolean;
	repositoryCount?: number | null;
	sessionsSkipped?: boolean;
	open?: "github" | "model" | "sessions" | null;
	onComputer?: () => void;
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
	});
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<SetupChecklistView
				progress={progress}
				state={state}
				installationUrl="https://github.com/apps/ytimesy/installations/new"
				repositoriesLoading={false}
				onComputer={options.onComputer}
				open={options.open ?? null}
				onToggle={() => {}}
				onHide={() => {}}
				onModelDone={() => {}}
				onSessionsDone={() => {}}
			/>
		</QueryClientProvider>,
	);
}

it("starts with three steps, each with its own icon, and the way to hide it", () => {
	const html = render({});
	expect(html).toContain("Get set up");
	expect(html).toContain("Step 1 of 2");
	for (const title of [
		"Connect GitHub",
		"Choose a model",
		"Bring your agent sessions",
	])
		expect(html).toContain(title);
	expect(html).toContain("Optional");
	expect(html).toContain(">Hide<");
	expect(html).toContain('aria-valuenow="0"');
	expect(html).toContain('aria-valuemax="2"');
	// The first step is the current one; the rest wait.
	expect(html.match(/data-status="current"/g)).toHaveLength(1);
	expect(html.match(/data-status="todo"/g)).toHaveLength(2);
	expect(html).not.toContain("0 of 3");
	expect(html).toContain(">Connect<");
	expect(html).toContain(">Choose<");
	expect(html).toContain(">Import<");
	// The optional import can be skipped without opening it.
	expect(html).toContain(">Skip<");
});

it("shows finished steps as checked and counts what is left", () => {
	const html = render({ githubConnected: true, repositoryCount: 2 });
	expect(html).toContain('aria-valuenow="1"');
	expect(html).toContain("1 to go.");
	expect(html).toContain("Step 2 of 2");
	expect(html).toContain("Connected");
	expect(html.match(/data-status="done"/g)).toHaveLength(1);
	expect(html).not.toContain(">Connect<");
	expect(html).toContain(">Choose<");
	expect(html).toContain(">Import<");
});

it("signing in to GitHub alone leaves the step open until the app is installed", () => {
	const html = render({ githubConnected: true, repositoryCount: 0 });
	expect(html).toContain('aria-valuenow="0"');
	expect(html).toContain(">Connect<");
});

it("opens a step in place", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		open: "model",
	});
	expect(html).toContain("Sign in with ChatGPT");
	expect(html).toContain('aria-expanded="true"');
});

it("keeps a skipped import out of the way", () => {
	const html = render({
		githubConnected: true,
		repositoryCount: 1,
		modelReady: true,
		sessionsSkipped: true,
	});
	expect(html).toContain('aria-valuenow="2"');
	expect(html).not.toContain(">Skip<");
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
	expect(html).toContain("1 of 2 done");
	expect(html).toContain('aria-label="Show the setup steps"');
	expect(html).toContain('aria-valuenow="1"');
});

it("offers this computer as an equal option in the desktop app only", () => {
	expect(render({})).not.toContain("Run chats on this computer");
	const html = render({ onComputer: () => {} });
	expect(html).toContain("Run chats on this computer");
	expect(html).toContain(">Set up<");
});

it("takes the same room whatever the steps' state, so the card never changes height", () => {
	// Every step's note is in the markup, one visible, so a finished step holds
	// the space of its blurb and the card stands in for itself before its
	// answers arrive (setup-slot.ts).
	for (const options of [
		{},
		{ githubConnected: true, repositoryCount: 1 },
		{
			githubConnected: true,
			repositoryCount: 1,
			modelReady: true,
			sessionsSkipped: true,
		},
	]) {
		const html = render(options);
		for (const text of [
			"ytimesy works in your repositories through its GitHub app.",
			"Connected",
			"Use a plan you already pay for, or your own API key.",
			"Ready",
			"Continue a local agent&#x27;s work here.",
			"Skipped. Import any time from Settings.",
			"A few quick steps. You can type your request now.",
		])
			expect(html).toContain(text);
	}
});
