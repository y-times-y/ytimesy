import "./setup-checklist.css";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	ArrowUpRight,
	Check,
	ChevronUp,
	Layers,
	SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	hasSessionsToBring,
	type SessionScan,
} from "#/domain/agent-session-counts";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import type { FirstRunState } from "#/domain/first-run";
import type { RepositoryChoice } from "#/domain/projects";
import type { SessionImportStatus } from "#/domain/session-import-view";
import {
	type SetupProgress,
	type SetupStepId,
	type SetupStepStatus,
	setupProgress,
} from "#/domain/setup-steps";
import { cn } from "#/lib/utils";
import { useHydrated } from "../app/first-paint";
import { authClient } from "../auth/client";
import { LazySessionDialog } from "../local-import/lazy-session-dialog";
import { LazySessionImportModal } from "../local-import/lazy-session-import-modal";
import { useSessionImport } from "../local-import/use-session-import";
import { useSessionScan } from "../local-import/use-session-scan";
import { requestJson } from "../projects/api";
import { GithubMark } from "../workspace/github-mark";
import { ModelOptions } from "./setup-options";
import {
	readSetupPrefs,
	type SetupPrefs,
	writeSetupPrefs,
} from "./setup-prefs";
import {
	SETUP_SLOT_SCRIPT,
	type SetupSlot,
	writeSetupSlot,
} from "./setup-slot";
import { getSetupState } from "./setup-state.fn";

const COPY: Record<
	SetupStepId,
	{ title: string; blurb: string; action: string }
> = {
	github: {
		title: "Connect GitHub",
		blurb: "ytimesy works in your repositories through its GitHub app.",
		action: "Connect",
	},
	model: {
		title: "Choose a model",
		blurb: "Use a plan you already pay for, or your own API key.",
		action: "Choose",
	},
	sessions: {
		title: "Bring your coding sessions",
		blurb: "Continue a local agent's work here.",
		action: "Choose sessions",
	},
};

const STEP_ICON: Record<SetupStepId, React.ReactNode> = {
	github: <GithubMark size={16} />,
	// Layers: choose between plans and keys.
	model: <Layers size={17} strokeWidth={1.7} />,
	// A local agent's terminal session.
	sessions: <SquareTerminal size={17} strokeWidth={1.7} />,
};

/**
 * A step's icon in a soft tile. A finished step gets a check badge, the
 * current one a brighter edge, and a later one is dimmed.
 */
function StepIcon({
	id,
	status,
}: {
	id: SetupStepId;
	status: SetupStepStatus;
}) {
	return (
		<span
			aria-hidden="true"
			data-status={status}
			className={cn(
				"relative grid size-9 shrink-0 place-items-center rounded-xl bg-foreground/[0.06] text-foreground/80 ring-1 ring-foreground/10 transition-colors",
				status === "current" &&
					"bg-foreground/10 text-foreground ring-foreground/30",
				(status === "todo" || status === "skipped") && "text-muted-foreground",
			)}
		>
			{STEP_ICON[id]}
			{status === "done" || status === "skipped" ? (
				<span
					className={cn(
						"absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full ring-2 ring-card",
						status === "done"
							? "bg-primary text-primary-foreground"
							: "bg-muted text-muted-foreground",
					)}
				>
					{status === "done" ? (
						<Check size={10} strokeWidth={3.5} />
					) : (
						<span className="text-[0.625rem] leading-none">–</span>
					)}
				</span>
			) : null}
		</span>
	);
}

/**
 * Whether the setup card still has something to ask (or is still working it
 * out). Other prompts wait on it, so a new account is not asked for several
 * things at once. Same reads as the card, so nothing extra is fetched.
 */
export function useSetupOpen(): boolean {
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const readState = useServerFn(getSetupState);
	const state = useQuery({
		queryKey: ["setup-state", userId],
		queryFn: () => readState(),
		enabled: Boolean(userId),
		staleTime: 15_000,
	});
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{
				repositories: RepositoryChoice[];
				installationUrl: string;
			}>("/api/github/repositories"),
		retry: false,
		refetchOnWindowFocus: true,
		enabled: Boolean(userId),
	});
	const [sessionsSkipped, setSessionsSkipped] = useState<boolean | null>(null);
	useEffect(() => {
		if (userId)
			setSessionsSkipped(
				readSetupPrefs(window.localStorage, userId).sessionsSkipped,
			);
	}, [userId]);
	if (!userId) return false;
	if (sessionsSkipped === null || !state.data || repositories.isPending)
		return true;
	const data: FirstRunState = state.data;
	return !setupProgress({
		state: data,
		repositoryCount: repositories.data
			? repositories.data.repositories.length
			: repositories.isError && data.githubConnected
				? 1
				: null,
		sessionsSkipped,
	}).complete;
}

/**
 * The setup card above a new chat's composer: GitHub, a model and (optional)
 * local sessions, each opening in place. It shows only while something is
 * left, never blocks the composer, and the person can hide it.
 */
export function SetupChecklist({
	sessionImport,
}: {
	/**
	 * The desktop app's coding-session import (the composer's folders and the
	 * handler for a chosen session). Absent in a browser: no sessions step.
	 */
	sessionImport?: {
		readonly currentFolder: string | null;
		readonly allowedFolders: readonly string[];
		readonly onReady: (prepared: PreparedImportView) => void;
		/** A session is already chosen for this draft (Settings, the folder chip): the step is done. */
		readonly continuing?: boolean;
	};
} = {}) {
	const hydrated = useHydrated();
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const readState = useServerFn(getSetupState);
	const state = useQuery({
		queryKey: ["setup-state", userId],
		queryFn: () => readState(),
		enabled: Boolean(userId),
		staleTime: 15_000,
	});
	// Same read as the project picker: connected once it lists repositories.
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{
				repositories: RepositoryChoice[];
				installationUrl: string;
			}>("/api/github/repositories"),
		retry: false,
		refetchOnWindowFocus: true,
		enabled: Boolean(userId),
	});
	const [prefs, setPrefs] = useState<SetupPrefs | null>(null);
	const [open, setOpen] = useState<SetupStepId | null>(null);
	const [choosing, setChoosing] = useState(false);
	// Counts only, read in the background from the app on this computer.
	const sessionScan = useSessionScan({ enabled: Boolean(sessionImport) });
	const bulk = useSessionImport(
		Boolean(sessionImport) &&
			sessionScan.supported &&
			sessionScan.scan.kind !== "off",
		sessionScan.scan.kind,
	);
	const offered = sessionsStepOffered({
		hasSessionImport: Boolean(sessionImport),
		supported: sessionScan.supported,
		hasSessionsToBring: hasSessionsToBring(sessionScan.scan),
		importRunning: bulk.status.phase === "running",
		continuing: Boolean(sessionImport?.continuing),
	});
	// Not decided yet: the card's place stays held instead of opening late.
	const sessionsPending =
		Boolean(sessionImport) &&
		sessionScan.supported &&
		sessionScan.scan.kind === "scanning" &&
		Boolean(prefs) &&
		!prefs?.sessionsSkipped &&
		!prefs?.sessionsImported;
	// Read after hydration: the server cannot know this browser's choices.
	useEffect(() => {
		if (userId) setPrefs(readSetupPrefs(window.localStorage, userId));
	}, [userId]);
	// A session chosen outside this step (Settings, the folder chip) finishes it too.
	const continuingChosen = Boolean(sessionImport?.continuing);
	useEffect(() => {
		if (continuingChosen && prefs && !prefs.sessionsImported && userId)
			update({ ...prefs, sessionsImported: true });
	});
	// The step is done once an import has finished with sessions in the store.
	const importFinished =
		bulk.status.phase === "idle" && bulk.status.imported > 0;
	useEffect(() => {
		if (importFinished && prefs && !prefs.sessionsImported && userId)
			update({ ...prefs, sessionsImported: true });
	});
	// Nothing until every answer is in: GitHub only counts as done once the
	// repository list has loaded, so deciding earlier flashes the card at
	// someone who finished setup long ago.
	const data: FirstRunState | undefined = state.data;
	const progress =
		userId && prefs && data && !repositories.isPending
			? setupProgress({
					state: data,
					// A failed lookup says nothing about the install: do not ask a signed-in person for it.
					repositoryCount: repositories.data
						? repositories.data.repositories.length
						: repositories.isError && data.githubConnected
							? 1
							: null,
					sessionsSkipped: prefs.sessionsSkipped,
					sessionsImported: prefs.sessionsImported,
					sessionsOffered: offered,
				})
			: null;
	// What this card takes up now; null while its answers are on their way.
	const slot: SetupSlot | null =
		// Signed out, or the answers cannot be read: no card is coming.
		(session.isPending === false && !userId) || state.isError
			? "none"
			: !progress
				? null
				: progress.complete
					? sessionsPending
						? null
						: "none"
					: prefs?.hidden
						? "bar"
						: "row";
	useEffect(() => {
		if (slot) writeSetupSlot(slot);
	}, [slot]);

	function update(next: SetupPrefs) {
		setPrefs(next);
		if (userId) writeSetupPrefs(window.localStorage, userId, next);
	}
	function shown() {
		if (!progress || !prefs || !data || slot === "none") return null;
		// Hiding folds the card into one line instead of losing it for good.
		if (prefs.hidden)
			return (
				<SetupChecklistBar
					progress={progress}
					onShow={() => update({ ...prefs, hidden: false })}
				/>
			);
		return (
			<SetupChecklistView
				progress={progress}
				state={data}
				installationUrl={repositories.data?.installationUrl}
				open={open}
				onToggle={(id) => setOpen((current) => (current === id ? null : id))}
				onHide={() => update({ ...prefs, hidden: true })}
				onModelDone={() => {
					setOpen(null);
					void state.refetch();
				}}
				{...(sessionImport && offered
					? {
							sessions: {
								scan: sessionScan.scan,
								status: bulk.status,
								onImport: bulk.start,
								onCancel: bulk.cancel,
								onChoose: () => setChoosing(true),
								onSkip: () => update({ ...prefs, sessionsSkipped: true }),
								choosing,
							},
						}
					: {})}
			/>
		);
	}
	return (
		<>
			<SetupSlotFrame hydrated={hydrated} waiting={slot === null}>
				{shown()}
			</SetupSlotFrame>
			{choosing && sessionImport && prefs ? (
				<LazySessionDialog
					onOpenChange={setChoosing}
					currentFolder={sessionImport.currentFolder}
					allowedFolders={sessionImport.allowedFolders}
					onReady={(prepared) => {
						update({ ...prefs, sessionsImported: true });
						sessionImport.onReady(prepared);
					}}
				/>
			) : null}
		</>
	);
}

/**
 * Whether the coding sessions step (a modal) is offered. Never while a session
 * is being continued: it was chosen from Settings or the folder chip, and a
 * modal over the composer then looks like a frozen app.
 */
export function sessionsStepOffered(input: {
	readonly hasSessionImport: boolean;
	readonly supported: boolean;
	readonly hasSessionsToBring: boolean;
	readonly importRunning: boolean;
	readonly continuing: boolean;
}) {
	return (
		input.hasSessionImport &&
		input.supported &&
		!input.continuing &&
		(input.hasSessionsToBring || input.importRunning)
	);
}

/**
 * The card's place from the first paint (setup-slot.ts). The new chat centers
 * its content and the card's answers arrive late, so while they are on their
 * way the slot holds invisible stand-ins of the flat row and of the folded
 * line; this device's saved choice (set by the inline script before the first
 * paint) shows the matching one, or neither.
 */
export function SetupSlotFrame({
	hydrated,
	waiting,
	children,
}: {
	hydrated: boolean;
	waiting: boolean;
	children: React.ReactNode;
}) {
	return (
		<>
			<div className="setup-slot" data-slot="row" suppressHydrationWarning>
				{waiting ? <SetupStandIns /> : children}
			</div>
			{!hydrated ? (
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: our own constant script, no user input.
					dangerouslySetInnerHTML={{ __html: SETUP_SLOT_SCRIPT }}
					suppressHydrationWarning
				/>
			) : null}
		</>
	);
}

/** The row and the folded line, invisible, so the composer already sits where it will. */
function SetupStandIns() {
	const state = { githubConnected: false, modelReady: false };
	const progress = setupProgress({
		state,
		repositoryCount: null,
		sessionsSkipped: false,
	});
	const nothing = () => undefined;
	return (
		<>
			<div className="setup-standin" data-standin="row" aria-hidden inert>
				<SetupChecklistView
					progress={progress}
					state={state}
					installationUrl={undefined}
					open={null}
					onToggle={nothing}
					onHide={nothing}
					onModelDone={nothing}
				/>
			</div>
			<div className="setup-standin" data-standin="bar" aria-hidden inert>
				<SetupChecklistBar progress={progress} onShow={nothing} />
			</div>
		</>
	);
}

/** What the one open step asks for, and what its button does. */
function stepCopy(id: SetupStepId, signedIn: boolean) {
	if (id === "github" && signedIn)
		return {
			title: "Install the ytimesy app",
			blurb: "So it can open your repositories.",
			action: "Install",
		};
	return COPY[id];
}

/** Connect GitHub (straight to GitHub) or install the app (straight to its page): no sub-cards. */
function GithubAction({
	signedIn,
	installationUrl,
}: {
	signedIn: boolean;
	installationUrl: string | undefined;
}) {
	const connect = useMutation({
		mutationFn: () => requestJson<{ url: string }>("/api/github/connect", {}),
		onSuccess: ({ url }) => window.location.assign(url),
	});
	if (signedIn)
		return installationUrl ? (
			<Button asChild size="lg" variant="outline">
				<a href={installationUrl} target="_blank" rel="noreferrer">
					Install
					<ArrowUpRight size={13} />
				</a>
			</Button>
		) : null;
	return (
		<Button
			type="button"
			size="lg"
			variant="outline"
			disabled={connect.isPending}
			onClick={() => connect.mutate()}
		>
			{connect.isPending ? "Opening GitHub…" : "Connect"}
		</Button>
	);
}

/**
 * The card itself, from plain props: one flat row for the one thing still
 * missing (GitHub, then a model, then on the desktop app the coding sessions
 * found on this computer), with a button that does it. Settings > Coding
 * sessions holds the same import for later.
 */
export function SetupChecklistView({
	progress,
	state: data,
	installationUrl,
	open,
	onToggle,
	onHide,
	onModelDone,
	sessions,
}: {
	progress: SetupProgress;
	state: FirstRunState;
	installationUrl: string | undefined;
	repositoriesLoading?: boolean;
	open: SetupStepId | null;
	onToggle: (id: SetupStepId) => void;
	onHide: () => void;
	onModelDone: () => void;
	/** The desktop app's coding sessions step, once GitHub and a model are done. */
	sessions?: {
		readonly scan: SessionScan;
		readonly status: SessionImportStatus;
		readonly onImport: () => void;
		readonly onCancel: () => void;
		readonly onChoose: () => void;
		readonly onSkip: () => void;
		/** The per-session dialog is open: the modal steps aside. */
		readonly choosing?: boolean;
	};
}) {
	// Found sessions open as a modal first (setupProgress puts them first).
	if (sessions && progress.current === "sessions")
		return (
			<LazySessionImportModal
				scan={sessions.scan}
				status={sessions.status}
				onImport={sessions.onImport}
				onCancel={sessions.onCancel}
				onChoose={sessions.onChoose}
				onSkip={sessions.onSkip}
				open={!sessions.choosing}
			/>
		);
	const step = progress.steps.find(
		(candidate) => !candidate.optional && candidate.status !== "done",
	);
	if (!step) return null;
	const copy = stepCopy(step.id, data.githubConnected);
	const expanded = open === step.id && step.id === "model";
	return (
		<section
			aria-labelledby="setup-title"
			className="mx-auto mb-3 w-full max-w-[44rem] rounded-2xl border border-foreground/10 text-[0.8125rem]"
		>
			<div className="flex items-center gap-3 px-4 py-3">
				<StepIcon id={step.id} status="current" />
				<div className="min-w-0 flex-1">
					<p id="setup-title" className="text-sm font-medium">
						{copy.title}
					</p>
					<p className="text-muted-foreground">{copy.blurb}</p>
				</div>
				{step.id === "github" ? (
					<GithubAction
						signedIn={data.githubConnected}
						installationUrl={installationUrl}
					/>
				) : (
					<Button
						type="button"
						size="lg"
						variant="outline"
						aria-expanded={expanded}
						onClick={() => onToggle(step.id)}
					>
						{copy.action}
					</Button>
				)}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="text-muted-foreground"
					onClick={onHide}
				>
					Hide
				</Button>
			</div>
			{expanded ? (
				<div className="px-4 pb-4">
					<ModelOptions
						ready={data.modelReady}
						xaiSubscription={data.xaiSubscription}
						claudeSubscription={data.claudeSubscription}
						onDone={onModelDone}
					/>
				</div>
			) : null}
		</section>
	);
}

/** The card folded into one line: what is left, and a way to open it again. */
export function SetupChecklistBar({
	progress,
	onShow,
}: {
	progress: SetupProgress;
	onShow: () => void;
}) {
	const percent = Math.round((progress.settled / progress.total) * 100);
	return (
		<button
			type="button"
			onClick={onShow}
			aria-label="Show the setup steps"
			className="group mx-auto mb-3 flex w-full max-w-[44rem] items-center gap-3 rounded-xl bg-card px-4 py-2.5 text-left text-[0.8125rem] text-card-foreground shadow-md shadow-black/20 ring-1 ring-foreground/10 transition-colors hover:bg-foreground/[0.04]"
		>
			<span className="font-medium">Finish setup</span>
			<span className="text-muted-foreground">
				{progress.current && progress.current !== "sessions"
					? `Step ${progress.settled + 1} of ${progress.total}: ${COPY[progress.current].title}`
					: `${progress.settled} of ${progress.total} done`}
			</span>
			<span
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={progress.total}
				aria-valuenow={progress.settled}
				aria-label="Setup progress"
				className="ml-auto hidden h-1 w-24 overflow-hidden rounded-full bg-foreground/10 sm:block"
			>
				<span
					className="block h-full rounded-full bg-primary"
					style={{ width: `${percent}%` }}
				/>
			</span>
			<ChevronUp
				size={15}
				className="text-muted-foreground transition-transform group-hover:text-foreground"
			/>
		</button>
	);
}
