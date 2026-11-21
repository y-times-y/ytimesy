import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, Check } from "lucide-react";
import { useState } from "react";
import {
	FIRST_RUN_STAGES,
	type FirstRunState,
	type FirstRunStep,
	firstRunDoneCookie,
	firstRunStage,
	firstRunStep,
} from "#/domain/first-run";
import type { RepositoryChoice } from "#/domain/projects";
import {
	UsageChoice,
	useInDesktopApp,
	useUsageChoice,
} from "../analytics/usage-choice";
import { useTrainingChoiceDefault } from "../app/privacy-region";
import { YtimesyBrand } from "../auth/onboarding-shell";
import { ContinueSessionCard } from "../local-import/continue-session-card";
import { requestJson } from "../projects/api";
import { useGithubConnectionNotice } from "../projects/github-connection-notice";
import { ChatgptSignIn } from "../sessions/chatgpt-sign-in";
import { ClaudeSetupTokenSignIn } from "../sessions/claude-setup-token-sign-in";
import { finishFirstRunFn } from "../sessions/codex-session.fn";
import { ModelConnections } from "../sessions/model-connections";
import { getModelConnections } from "../sessions/model-connections.fn";
import { ModelProviderLogo } from "../sessions/model-provider-logo";
import { SubscriptionMark } from "../sessions/subscription-mark";
import { XaiSubscriptionSignIn } from "../sessions/xai-subscription-sign-in";
import {
	TrainingChoice,
	useTrainingChoiceSave,
} from "../workspace/training-consent-prompt";
import "./first-run.css";

const STAGE_LABELS = {
	github: "GitHub",
	model: "Model",
	sessions: "Sessions",
	privacy: "Privacy",
} as const;

const HEADINGS: Record<FirstRunStep, { title: string; lede: string }> = {
	github: {
		title: "Connect GitHub",
		lede: "ytimesy works in your repositories through its GitHub app.",
	},
	install: {
		title: "Connect GitHub",
		lede: "ytimesy works in your repositories through its GitHub app.",
	},
	model: {
		title: "Choose a model",
		lede: "Use a plan you already pay for, or your own API key.",
	},
	sessions: {
		title: "Bring your agent sessions",
		lede: "Optional. Continue a local agent's work here.",
	},
	privacy: {
		title: "Your privacy choice",
		lede: "Choose how ytimesy may use your chats.",
	},
};

/**
 * Leaves the first run for good (this account): the workspace opens even
 * without a project, and the composer's project picker adds the first one.
 */
async function finishFirstRun(userId: string | undefined) {
	// biome-ignore lint/suspicious/noDocumentCookie: one small cookie the server reads; cookieStore is missing in older Safari.
	if (userId) document.cookie = firstRunDoneCookie(userId);
	// The account's record covers other browsers; the cookie alone still works if it fails.
	await finishFirstRunFn().catch(() => undefined);
	window.location.assign("/");
}

/**
 * A new account's first run, before its first project: GitHub (sign in and
 * install the app), then a model and local agent sessions (both skippable),
 * then the training-data choice (recorded on Continue).
 * No repository is picked here: the composer's project picker adds the first
 * project, and an import adds the projects it needs. The server says where
 * it stands, so the right step paints first.
 */
export function FirstRun({
	state,
	userId,
}: {
	state: FirstRunState;
	userId?: string;
}) {
	const [modelDone, setModelDone] = useState(state.modelReady);
	const [sessionsDone, setSessionsDone] = useState(false);
	// Same read as the repository picker: connected once it lists repositories.
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{
				repositories: RepositoryChoice[];
				installationUrl: string;
			}>("/api/github/repositories"),
		retry: false,
		// The app is installed in another tab; pick it up on return.
		refetchOnWindowFocus: true,
	});
	const githubConnected = repositories.isPending
		? state.githubConnected
		: Boolean(repositories.data);
	const step = firstRunStep({
		githubConnected,
		repositoryCount: repositories.data?.repositories.length ?? null,
		modelDone,
		sessionsDone,
	});
	const stage = firstRunStage(step);
	const finish = () => finishFirstRun(userId);
	return (
		<main className="first-run">
			<header className="first-run-top">
				<YtimesyBrand />
			</header>
			<section className="first-run-card" aria-labelledby="first-run-title">
				<ol
					className="first-run-progress"
					aria-label={`Setup, ${STAGE_LABELS[FIRST_RUN_STAGES[stage]]}`}
				>
					{FIRST_RUN_STAGES.map((id, index) => (
						<li
							key={id}
							data-state={
								index < stage ? "done" : index === stage ? "current" : undefined
							}
							aria-current={index === stage ? "step" : undefined}
						>
							{STAGE_LABELS[id]}
						</li>
					))}
				</ol>
				<div className="first-run-heading">
					<h1 id="first-run-title">{HEADINGS[step].title}</h1>
					<p>{HEADINGS[step].lede}</p>
				</div>
				{step === "privacy" ? (
					<PrivacyStep userId={userId} onDone={finish} />
				) : step === "sessions" ? (
					<SessionsStep onDone={() => setSessionsDone(true)} />
				) : step === "model" ? (
					<ModelStep
						ready={state.modelReady}
						xaiSubscription={state.xaiSubscription}
						claudeSubscription={state.claudeSubscription}
						onDone={() => setModelDone(true)}
					/>
				) : (
					<GithubStep
						signedIn={githubConnected}
						checking={githubConnected && repositories.isPending}
						installationUrl={repositories.data?.installationUrl}
					/>
				)}
			</section>
		</main>
	);
}

/**
 * Two parts: sign in with GitHub (OAuth through the app), then install the
 * app on the repositories ytimesy may work in. Signing in alone reaches none.
 */
export function GithubStep({
	signedIn,
	checking,
	installationUrl,
}: {
	signedIn: boolean;
	/** Signed in; the app's repositories are still loading. */
	checking: boolean;
	installationUrl: string | undefined;
}) {
	const [notice] = useGithubConnectionNotice();
	const connect = useMutation({
		mutationFn: () => requestJson<{ url: string }>("/api/github/connect", {}),
		onSuccess: ({ url }) => window.location.assign(url),
	});
	const [installOpened, setInstallOpened] = useState(false);
	return (
		<>
			{notice ? <p role="alert">{notice}</p> : null}
			{connect.error ? <p role="alert">{connect.error.message}</p> : null}
			<ol className="first-run-tasks">
				<li data-done={signedIn || undefined}>
					<span className="first-run-task-icon">
						<GitHubMark />
					</span>
					<span className="first-run-task-copy">
						<strong>Sign in with GitHub</strong>
						<small>Links your GitHub account</small>
					</span>
					{signedIn ? (
						<span className="first-run-connected">
							<Check size={14} strokeWidth={2.6} />
							Connected
						</span>
					) : (
						<button
							type="button"
							className="first-run-primary"
							disabled={connect.isPending}
							onClick={() => connect.mutate()}
						>
							{connect.isPending ? "Opening GitHub…" : "Connect"}
						</button>
					)}
				</li>
				<li data-pending={!signedIn || undefined}>
					<span className="first-run-task-icon">
						<img src="/brand/mark.svg" width={16} height={16} alt="" />
					</span>
					<span className="first-run-task-copy">
						<strong>Install the ytimesy app</strong>
						<small>
							{installOpened
								? "Finish on GitHub. This page updates on its own."
								: "Give it access to your repositories"}
						</small>
					</span>
					{signedIn && installationUrl ? (
						<a
							className={
								installOpened ? "first-run-secondary" : "first-run-primary"
							}
							href={installationUrl}
							target="_blank"
							rel="noreferrer"
							onClick={() => setInstallOpened(true)}
						>
							Install
							<ArrowUpRight size={14} />
						</a>
					) : (
						<span className="first-run-task-wait">
							{checking ? "Checking…" : "After sign-in"}
						</span>
					)}
				</li>
			</ol>
		</>
	);
}

function GitHubMark() {
	return (
		<svg
			width={16}
			height={16}
			viewBox="0 0 24 24"
			fill="currentColor"
			aria-hidden="true"
		>
			<path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
		</svg>
	);
}

/** Optional: the same import card as Settings > Import; Continue never waits on it. */
export function SessionsStep({
	onDone = () => finishFirstRun(undefined),
}: {
	onDone?: () => void;
}) {
	return (
		<>
			<ContinueSessionCard githubConnected heading={false} />
			<div className="first-run-actions">
				<button
					type="button"
					className="first-run-primary"
					onClick={onDone}
					title="Skip or finish later: import any time from Settings > Import."
				>
					Continue
				</button>
			</div>
		</>
	);
}

/**
 * "Help improve ytimesy", on (off in the EU/UK) until the user changes it. Continue records
 * the choice (on or off, with the policy version shown) and leaves the first
 * run; leaving any other way records nothing, and the workspace shows the
 * same card once.
 */
export function PrivacyStep({
	userId,
	onDone = () => finishFirstRun(undefined),
}: {
	userId?: string;
	onDone?: () => void;
}) {
	const [enabled, setEnabled] = useState(useTrainingChoiceDefault());
	const save = useTrainingChoiceSave(userId);
	// The desktop app asks about analytics here too, not in a second banner.
	const desktop = useInDesktopApp();
	const usage = useUsageChoice();
	return (
		<>
			<TrainingChoice
				enabled={enabled}
				onChange={setEnabled}
				disabled={save.isPending}
			/>
			<UsageChoice
				tier={usage.tier}
				enabled={usage.enabled}
				onChange={usage.setEnabled}
				disabled={save.isPending}
			/>
			{save.error ? <p role="alert">{save.error.message}</p> : null}
			<div className="first-run-actions">
				<button
					type="button"
					className="first-run-primary"
					disabled={save.isPending}
					onClick={() =>
						save.mutate(enabled, {
							onSuccess: () => {
								if (desktop) usage.save();
								onDone();
							},
						})
					}
				>
					{save.isPending ? "Saving…" : "Continue"}
				</button>
			</div>
		</>
	);
}

export function ModelStep({
	ready: readyAtLoad,
	xaiSubscription = false,
	claudeSubscription = false,
	onDone = () => window.location.assign("/"),
}: {
	ready: boolean;
	/** Offer SuperGrok sign-in (its feature switch is on). */
	xaiSubscription?: boolean;
	/** Offer the Claude plan's setup token (its feature switch is on). */
	claudeSubscription?: boolean;
	/** After Continue or Later: the next step (default: the workspace). */
	onDone?: () => void;
}) {
	const readConnections = useServerFn(getModelConnections);
	const [chatgptConnected, setChatgptConnected] = useState(false);
	const [addingKey, setAddingKey] = useState(false);
	const connections = useQuery({
		queryKey: ["model-connections"],
		queryFn: () => readConnections(),
	});
	const [grokConnected, setGrokConnected] = useState(false);
	const [claudeConnected, setClaudeConnected] = useState(false);
	const keySaved = (connections.data ?? []).some((row) => !row.subscription);
	const ready =
		readyAtLoad ||
		chatgptConnected ||
		claudeConnected ||
		grokConnected ||
		keySaved;
	// Codex and the API key always; Claude and Grok while their switches are on.
	const cards = 2 + Number(claudeSubscription) + Number(xaiSubscription);
	return (
		<>
			<div
				className="first-run-models"
				data-count={cards > 2 ? cards : undefined}
			>
				<div
					className="first-run-model"
					data-done={chatgptConnected || undefined}
				>
					<span className="first-run-logos">
						<SubscriptionMark brand="codex" size={26} />
					</span>
					<strong>Your Codex subscription</strong>
					<ChatgptSignIn onConnected={() => setChatgptConnected(true)} />
				</div>
				{claudeSubscription ? (
					<div
						className="first-run-model"
						data-done={claudeConnected || undefined}
					>
						<span className="first-run-logos">
							<SubscriptionMark brand="claude" size={26} />
						</span>
						<strong>Your Claude subscription</strong>
						<ClaudeSetupTokenSignIn
							onConnected={() => setClaudeConnected(true)}
						/>
					</div>
				) : null}
				{xaiSubscription ? (
					<div
						className="first-run-model"
						data-done={grokConnected || undefined}
					>
						<span className="first-run-logos">
							<SubscriptionMark brand="grok" size={26} />
						</span>
						<strong>Your Grok subscription</strong>
						<XaiSubscriptionSignIn onConnected={() => setGrokConnected(true)} />
					</div>
				) : null}
				<div className="first-run-model" data-done={keySaved || undefined}>
					<span className="first-run-logos">
						{["openai", "anthropic", "google", "openrouter"].map((provider) => (
							<ModelProviderLogo key={provider} provider={provider} size={22} />
						))}
					</span>
					<strong>Your API key</strong>
					{keySaved ? (
						<span className="first-run-connected">
							<Check size={14} strokeWidth={2.6} />
							Key saved
						</span>
					) : (
						<button
							type="button"
							className="first-run-secondary"
							aria-expanded={addingKey}
							onClick={() => setAddingKey((open) => !open)}
						>
							Add a key
						</button>
					)}
				</div>
			</div>
			{addingKey ? (
				<div className="first-run-keys">
					<ModelConnections startAdding />
				</div>
			) : null}
			<div className="first-run-actions">
				<button
					type="button"
					className="first-run-primary"
					disabled={!ready}
					onClick={onDone}
				>
					Continue
				</button>
				{ready ? null : (
					<button type="button" className="first-run-later" onClick={onDone}>
						Later
					</button>
				)}
			</div>
		</>
	);
}
