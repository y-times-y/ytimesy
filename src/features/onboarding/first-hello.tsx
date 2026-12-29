import "./first-hello.css";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type {
	AgentSessionRow,
	OpenedSessionView,
} from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	carryOnLine,
	helloGreeting,
	type RepositoryAttention,
	repositoryFinding,
	sessionToCarryOn,
} from "#/domain/first-hello";
import type { Project, RepositoryChoice } from "#/domain/projects";
import { connectedRepositories } from "#/domain/work-items";
import { shownError } from "#/lib/shown-error";
import { useInDesktopApp } from "../analytics/usage-choice";
import { authClient } from "../auth/client";
import { LazySessionDialog } from "../local-import/lazy-session-dialog";
import { withinTime } from "../local-import/modal-release";
import {
	useAllowedFolders,
	useSessionScan,
} from "../local-import/use-session-scan";
import { requestJson } from "../projects/api";
import { OpenFolderButton } from "../projects/open-folder";
import { GithubMark } from "../workspace/github-mark";
import { rememberFirstHello } from "./first-chat-card";
import { getSetupState } from "./setup-state.fn";

/** Reading GitHub never holds the greeting longer than this. */
const LOOK_LIMIT_MS = 8_000;
const READ_SESSION_LIMIT_MS = 15_000;
/** Set while the person is away at GitHub: the picker opens when they are back. */
const CHOOSING_KEY = "ytimesy.choosing-repository";

export type FirstHelloActions = {
	/** Opens the project picker, which also connects GitHub and installs the app. */
	readonly onChooseRepository: () => void;
	readonly onOpenedFolder: (project: Project) => void;
	/** A coding session from this computer became a chat, and its work goes on. */
	readonly onCarryOn: (opened: OpenedSessionView) => Promise<void>;
};

/**
 * The first screen of a new account: the app says one true thing about the
 * person's work and offers to do it. Nothing here runs a model; what the
 * message still needs (a repository, a plan) is asked for once it is sent.
 */
export function FirstHello({
	accountName,
	project,
	projects,
	waiting,
	onSend,
	...actions
}: FirstHelloActions & {
	readonly accountName: string | null | undefined;
	readonly project: Project | undefined;
	readonly projects: readonly Project[];
	/** A message was sent and waits in the box for a project. */
	readonly waiting: boolean;
	readonly onSend: (text: string) => void;
}) {
	useEffect(rememberFirstHello, []);
	return project ? (
		<ProjectHello project={project} onSend={onSend} />
	) : (
		<NoProjectHello
			greeting={helloGreeting(accountName)}
			projects={projects}
			waiting={waiting}
			{...actions}
		/>
	);
}

function HelloFrame(props: {
	readonly line: ReactNode;
	readonly children?: ReactNode;
}) {
	return (
		<section className="first-hello" aria-label="Welcome">
			<h2>{props.line}</h2>
			{props.children ? (
				<div className="first-hello-actions">{props.children}</div>
			) : null}
		</section>
	);
}

function ProjectHello({
	project,
	onSend,
}: {
	readonly project: Project;
	readonly onSend: (text: string) => void;
}) {
	const repository = useMemo(
		() => connectedRepositories([project])[0],
		[project],
	);
	const looked = useQuery({
		queryKey: ["repository-attention", repository?.repositoryId],
		enabled: repository !== undefined,
		staleTime: 60_000,
		retry: false,
		queryFn: async (): Promise<RepositoryAttention | null> => {
			if (!repository) return null;
			const { installationId, repositoryId } = repository;
			const answer = await withinTime(
				requestJson<{ attention: RepositoryAttention }>(
					`/api/github/attention?installationId=${installationId}&repositoryId=${repositoryId}`,
				),
				LOOK_LIMIT_MS,
				null,
			);
			return answer?.attention ?? null;
		},
	});
	const name = repository?.name ?? project.name;
	if (repository && looked.isPending)
		return (
			<HelloFrame
				line={
					<span className="session-shimmer" role="status">
						Looking at {name}…
					</span>
				}
			/>
		);
	const { line, action } = repositoryFinding(name, looked.data ?? null);
	return (
		<HelloFrame line={line}>
			{action ? (
				<button
					type="button"
					className="first-hello-primary"
					title={action.request}
					onClick={() => onSend(action.request)}
				>
					{action.label}
				</button>
			) : null}
		</HelloFrame>
	);
}

function NoProjectHello({
	greeting,
	projects,
	waiting,
	onChooseRepository,
	onOpenedFolder,
	onCarryOn,
}: FirstHelloActions & {
	readonly greeting: string;
	readonly projects: readonly Project[];
	readonly waiting: boolean;
}) {
	const desktop = useInDesktopApp();
	const { supported, scan } = useSessionScan();
	const [somethingElse, setSomethingElse] = useState(false);
	const session = useMemo(
		() =>
			scan.kind === "ready" ? sessionToCarryOn(scan.answer, Date.now()) : null,
		[scan],
	);
	const looking = supported && scan.kind === "scanning";
	const repositoryButton = (primary: boolean) => (
		<ChooseRepository
			className={primary ? "first-hello-primary" : "first-hello-secondary"}
			onChoose={onChooseRepository}
		/>
	);
	if (desktop && session && !somethingElse && !waiting)
		return (
			<HelloFrame line={`${greeting} ${carryOnLine(session)}`}>
				<CarryOn session={session} onCarryOn={onCarryOn} />
				<button
					type="button"
					className="first-hello-secondary"
					onClick={() => setSomethingElse(true)}
				>
					Something else
				</button>
			</HelloFrame>
		);
	return (
		<HelloFrame
			line={
				// Which line shows is CSS on <html data-desktop>, set before the first
				// paint, so the server's render and the first client render agree.
				<>
					<span className="first-hello-web">
						{waiting
							? "Choose a repository and I’ll start on it."
							: `${greeting} Show me a project and I’ll tell you what needs attention.`}
					</span>
					<span className="first-hello-desktop">
						{waiting ? (
							"Open a folder and I’ll start on it."
						) : somethingElse ? (
							"What should we work on?"
						) : looking || !desktop ? (
							<span className="session-shimmer">
								{greeting} Looking at your recent work…
							</span>
						) : (
							`${greeting} Open a folder and let’s get to work.`
						)}
					</span>
				</>
			}
		>
			<span className="first-hello-web">{repositoryButton(true)}</span>
			<span className="first-hello-desktop">
				{desktop ? (
					<OpenFolderButton
						className="first-hello-primary"
						projects={projects}
						onOpened={onOpenedFolder}
					/>
				) : null}
				{repositoryButton(false)}
			</span>
		</HelloFrame>
	);
}

/** Straight to GitHub when it is not connected yet, and back to the list of repositories. */
function ChooseRepository(props: {
	readonly className: string;
	readonly onChoose: () => void;
}) {
	const { onChoose } = props;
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
		enabled: state.data?.githubConnected === true,
	});
	const connect = useMutation({
		mutationFn: () => requestJson<{ url: string }>("/api/github/connect", {}),
		onSuccess: ({ url }) => {
			setChoosing(true);
			window.location.assign(url);
		},
	});
	const back = repositories.isSuccess;
	useEffect(() => {
		if (!back || !wasChoosing()) return;
		setChoosing(false);
		onChoose();
	}, [back, onChoose]);
	return (
		<>
			<button
				type="button"
				className={props.className}
				disabled={connect.isPending}
				onClick={() =>
					state.data?.githubConnected === false ? connect.mutate() : onChoose()
				}
			>
				<GithubMark size={16} />
				{connect.isPending ? "Opening GitHub…" : "Choose a repository"}
			</button>
			{connect.error ? (
				<p className="first-hello-error" role="alert">
					{shownError(connect.error)}
				</p>
			) : null}
		</>
	);
}

function wasChoosing() {
	try {
		return window.sessionStorage.getItem(CHOOSING_KEY) === "1";
	} catch {
		return false;
	}
}
function setChoosing(on: boolean) {
	try {
		if (on) window.sessionStorage.setItem(CHOOSING_KEY, "1");
		else window.sessionStorage.removeItem(CHOOSING_KEY);
	} catch {
		// Without storage the person presses the button once more.
	}
}

/**
 * Makes the session a chat here and goes on with it. Anything that needs a
 * choice (its folder is not allowed yet, a read that failed) goes to the
 * Continue a session dialog, which asks for it.
 */
function CarryOn({
	session,
	onCarryOn,
}: {
	readonly session: AgentSessionRow;
	readonly onCarryOn: (opened: OpenedSessionView) => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const allowedFolders = useAllowedFolders(true);
	const open = useMutation({
		mutationFn: async () => {
			const opened = await openSession(session, allowedFolders);
			if (opened) await onCarryOn(opened);
			else setAsking(true);
		},
		onError: () => setAsking(true),
	});
	return (
		<>
			<button
				type="button"
				className="first-hello-primary"
				disabled={open.isPending}
				onClick={() => open.mutate()}
			>
				{open.isPending ? "Opening…" : "Carry on"}
			</button>
			{asking ? (
				<LazySessionDialog
					onOpenChange={setAsking}
					currentFolder={session.folder}
					allowedFolders={allowedFolders}
					onReady={onCarryOn}
				/>
			) : null}
		</>
	);
}

/** The session as a chat, or null when the person has to choose something first. */
async function openSession(
	session: AgentSessionRow,
	allowedFolders: readonly string[],
): Promise<OpenedSessionView | null> {
	const sessions = desktopBridge()?.local?.agentSessions;
	if (!sessions) return null;
	const read = await withinTime(
		sessions.prepare(session.id),
		READ_SESSION_LIMIT_MS,
		null,
	);
	if (!read?.ok) return null;
	const { prepared } = read;
	const allowed =
		prepared.folderGone ||
		prepared.folderAllowed === true ||
		allowedFolders.includes(prepared.folder);
	if (!allowed) return null;
	const adopted = await sessions.adopt(prepared.importId);
	return adopted.ok ? { chatId: adopted.chatId, folder: adopted.folder } : null;
}
