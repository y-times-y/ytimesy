import { formatDistanceToNowStrict } from "date-fns";
import { ArrowLeft, Cloud, Laptop, RefreshCw } from "lucide-react";
import { useEffect, useId, useState } from "react";
import {
	type DesktopBridge,
	desktopBridge,
	type HandoffChoices,
	type HandoffPlanView,
	type HandoffResult,
	type LocalSessionList,
	type LocalSessionSummary,
} from "#/domain/desktop-bridge";
import {
	filterSessions,
	handoffBlocker,
	initialChoices,
	sessionMeta,
	sessionTitle,
} from "#/domain/desktop-handoff";
import { captureAnalytics } from "../analytics/client";
import { LocalAgentMark } from "./local-agent-mark";
import "./desktop-handoff.css";
import "./import-primary.css";

export type CreatedImport = {
	readonly importId: string;
	readonly code?: string;
	readonly expiresAt: string;
};

type Phase =
	| { readonly kind: "listing" }
	| { readonly kind: "list"; readonly list: LocalSessionList }
	| { readonly kind: "planning"; readonly session: LocalSessionSummary }
	| {
			readonly kind: "plan";
			readonly session: LocalSessionSummary;
			readonly code: string;
			readonly plan: HandoffPlanView;
	  }
	| {
			readonly kind: "running";
			readonly session: LocalSessionSummary;
			readonly code: string;
	  }
	| { readonly kind: "done"; readonly openUrl: string; readonly note: string }
	| {
			readonly kind: "error";
			readonly error: string;
			readonly next: string;
			/** Where Try again goes: the same session's plan, or the list. */
			readonly session?: LocalSessionSummary;
			readonly code?: string;
	  };

/**
 * The desktop app's side of "Continue your agent session": the sessions on
 * this computer, the plan for the one picked, and the import itself, run by
 * the app (window.ytimesyDesktop) instead of by a local agent the user
 * pastes a prompt into. Shown only after the user opens it, so the page's
 * first paint does not depend on it.
 */
export function DesktopHandoff({
	createImport,
	onImport,
	onClose,
}: {
	createImport: () => Promise<CreatedImport>;
	/** The card follows this import's status (and stops waiting on cancel). */
	onImport: (created: CreatedImport | null) => void;
	onClose: () => void;
}) {
	const bridge = desktopBridge() as DesktopBridge;
	const [phase, setPhase] = useState<Phase>({ kind: "listing" });
	const [query, setQuery] = useState("");
	const [choices, setChoices] = useState<HandoffChoices>(initialChoices());
	const [progress, setProgress] = useState<string | null>(null);
	const searchId = useId();

	const list = () => {
		setPhase({ kind: "listing" });
		bridge.listLocalSessions().then(
			(result) => setPhase({ kind: "list", list: result }),
			(error: unknown) =>
				setPhase({
					kind: "error",
					error: messageOf(
						error,
						"Could not read the sessions on this computer.",
					),
					next: "Try again.",
				}),
		);
	};
	// The list is read once, when the panel opens.
	// biome-ignore lint/correctness/useExhaustiveDependencies: on open only.
	useEffect(list, []);
	useEffect(() => bridge.onHandoffProgress(setProgress), [bridge]);

	const apply = (
		result: HandoffResult,
		session: LocalSessionSummary,
		code: string,
	) => {
		switch (result.step) {
			case "plan":
				setChoices((current) =>
					// A re-check keeps what the user already chose.
					phase.kind === "plan" ? current : initialChoices(result.plan),
				);
				return setPhase({ kind: "plan", session, code, plan: result.plan });
			case "needs-decision":
				return setPhase({
					kind: "error",
					error: result.needs.join(" "),
					next: "Change the choices and try again.",
					session,
					code,
				});
			case "done":
				captureAnalytics("local_handoff_finished", {
					outcome: "done",
					agent: session.agent,
				});
				return setPhase({
					kind: "done",
					openUrl: result.done.openUrl,
					note: doneNote(result.done.pushed, result.done.branch),
				});
			case "cancelled":
				return list();
			case "error":
				captureAnalytics("local_handoff_finished", {
					outcome: "error",
					agent: session.agent,
				});
				return setPhase({
					kind: "error",
					error: result.error,
					next: result.next,
					session,
					code,
				});
		}
	};

	const plan = async (session: LocalSessionSummary, code?: string) => {
		setPhase({ kind: "planning", session });
		setProgress(null);
		try {
			let useCode = code;
			if (!useCode) {
				const created = await createImport();
				if (!created.code)
					throw new Error("Reload ytimesy to continue sessions from here.");
				onImport(created);
				useCode = created.code;
			}
			const result = await bridge.planHandoff({
				code: useCode,
				session: { tool: session.tool, id: session.id },
				choices: phase.kind === "plan" ? choices : initialChoices(),
			});
			apply(result, session, useCode);
		} catch (error) {
			setPhase({
				kind: "error",
				error: messageOf(error, "Could not plan the import."),
				next: "Try again.",
			});
		}
	};

	const run = async (session: LocalSessionSummary, code: string) => {
		setPhase({ kind: "running", session, code });
		setProgress(null);
		try {
			apply(
				await bridge.runHandoff({
					code,
					session: { tool: session.tool, id: session.id },
					choices,
				}),
				session,
				code,
			);
		} catch (error) {
			setPhase({
				kind: "error",
				error: messageOf(error, "The import stopped."),
				next: "Try again; finished steps are skipped.",
				session,
				code,
			});
		}
	};

	/** Back to the list: an import that was only planned is cancelled. */
	const back = (code?: string) => {
		if (code) {
			captureAnalytics("local_handoff_finished", { outcome: "cancelled" });
			void bridge.cancelHandoff(code).catch(() => {});
			onImport(null);
		}
		list();
	};

	return (
		<div className="desktop-handoff" aria-live="polite">
			{phase.kind === "listing" ? (
				<p className="desktop-handoff-note">
					Reading the sessions on this computer…
				</p>
			) : null}
			{phase.kind === "list" ? (
				<SessionList
					list={phase.list}
					query={query}
					searchId={searchId}
					onQuery={setQuery}
					onPick={(session) => void plan(session)}
					onRefresh={list}
					onClose={onClose}
				/>
			) : null}
			{phase.kind === "planning" ? (
				<p className="desktop-handoff-note">
					Planning “{sessionTitle(phase.session)}”…
				</p>
			) : null}
			{phase.kind === "plan" ? (
				<PlanPanel
					plan={phase.plan}
					choices={choices}
					onChoices={setChoices}
					onBack={() => back(phase.code)}
					onRecheck={() => void plan(phase.session, phase.code)}
					onRun={() => void run(phase.session, phase.code)}
				/>
			) : null}
			{phase.kind === "running" ? (
				<p className="desktop-handoff-note">
					{progress ?? "Pushing your work and uploading the session…"}
				</p>
			) : null}
			{phase.kind === "done" ? (
				<div className="desktop-handoff-done">
					<p className="desktop-handoff-note">{phase.note}</p>
					<a className="desktop-handoff-primary" href={phase.openUrl}>
						<Cloud size={14} aria-hidden="true" />
						Open the cloud chat
					</a>
				</div>
			) : null}
			{phase.kind === "error" ? (
				<div className="desktop-handoff-error" role="alert">
					<p>{phase.error}</p>
					<p className="desktop-handoff-note">{phase.next}</p>
					<div className="desktop-handoff-actions">
						<button
							type="button"
							className="desktop-handoff-secondary"
							onClick={() => back(phase.code)}
						>
							<ArrowLeft size={14} aria-hidden="true" />
							Sessions
						</button>
						{phase.session ? (
							<button
								type="button"
								className="desktop-handoff-primary"
								onClick={() => {
									const { session, code } = phase;
									if (session) void plan(session, code);
								}}
							>
								Try again
							</button>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	);
}

function SessionList({
	list,
	query,
	searchId,
	onQuery,
	onPick,
	onRefresh,
	onClose,
}: {
	list: LocalSessionList;
	query: string;
	searchId: string;
	onQuery: (query: string) => void;
	onPick: (session: LocalSessionSummary) => void;
	onRefresh: () => void;
	onClose: () => void;
}) {
	const shown = filterSessions(list.sessions, query);
	return (
		<>
			<div className="desktop-handoff-bar">
				<label htmlFor={searchId} className="sr-only">
					Search sessions
				</label>
				<input
					id={searchId}
					className="desktop-handoff-search"
					placeholder="Search by title, folder or branch"
					value={query}
					onChange={(event) => onQuery(event.target.value)}
				/>
				<button
					type="button"
					className="desktop-handoff-icon"
					onClick={onRefresh}
					title="Read the sessions again"
					aria-label="Refresh"
				>
					<RefreshCw size={14} aria-hidden="true" />
				</button>
				<button
					type="button"
					className="desktop-handoff-secondary"
					onClick={onClose}
				>
					Close
				</button>
			</div>
			{list.sessions.length === 0 ? (
				<p className="desktop-handoff-note">
					No coding-agent sessions on this computer yet. Sessions from Claude
					Code, Codex, Cursor, Gemini CLI, OpenCode, Pi and Grok show up here.
				</p>
			) : shown.length === 0 ? (
				<p className="desktop-handoff-note">No session matches.</p>
			) : (
				<ul className="desktop-handoff-list">
					{shown.map((session) => (
						<li key={`${session.tool}:${session.id}`}>
							<button
								type="button"
								className="desktop-handoff-session"
								onClick={() => onPick(session)}
								title={`Continue this session in the cloud (${session.folder})`}
							>
								<LocalAgentMark agent={session.agent} size={16} />
								<span className="desktop-handoff-session-text">
									<span className="desktop-handoff-session-title">
										{sessionTitle(session)}
									</span>
									<span className="desktop-handoff-session-meta">
										{sessionMeta(session)}
									</span>
								</span>
								<span className="desktop-handoff-session-when">
									{formatDistanceToNowStrict(session.updatedAt, {
										addSuffix: true,
									})}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</>
	);
}

function PlanPanel({
	plan,
	choices,
	onChoices,
	onBack,
	onRecheck,
	onRun,
}: {
	plan: HandoffPlanView;
	choices: HandoffChoices;
	onChoices: (choices: HandoffChoices) => void;
	onBack: () => void;
	onRecheck: () => void;
	onRun: () => void;
}) {
	const blocker = handoffBlocker(plan, choices);
	const branch = plan.branch;
	const target = plan.target;
	const untracked = branch?.untracked ?? [];
	const mayBePublic =
		branch?.visibility === "public" || branch?.visibility === "unknown";
	const toggleSecret = (name: string, on: boolean) =>
		onChoices({
			...choices,
			secretNames: on
				? [...choices.secretNames, name]
				: choices.secretNames.filter((item) => item !== name),
		});
	return (
		<div className="desktop-handoff-plan">
			<p className="desktop-handoff-plan-title">
				<Laptop size={14} aria-hidden="true" />
				<span>
					{plan.session.title ?? "This session"}
					<span className="desktop-handoff-note">
						{" "}
						· {plan.session.agentName} · {plan.session.folder}
					</span>
				</span>
			</p>
			<ul className="desktop-handoff-facts">
				{target.kind === "project" ? (
					<li>
						{target.newProject
							? `Adds ${target.repository} as a new project.`
							: `Continues in ${target.projectName}.`}
					</li>
				) : null}
				{target.kind === "grant-access" ? (
					<li>
						ytimesy cannot see {target.repository} yet.{" "}
						<a href={target.connectUrl} target="_blank" rel="noreferrer">
							Give access
						</a>
						, then check again.
					</li>
				) : null}
				{target.kind === "no-repository" ? (
					<li>
						{target.canCreateRepository ? (
							<label className="desktop-handoff-inline">
								New private repository (with your GitHub login):
								<input
									className="desktop-handoff-search"
									value={choices.createRepository ?? ""}
									onChange={(event) =>
										onChoices({
											...choices,
											createRepository: event.target.value.trim(),
										})
									}
								/>
							</label>
						) : (
							"This folder has no GitHub repository."
						)}
					</li>
				) : null}
				{branch ? (
					<li>
						{branch.wholeFolder
							? `Pushes the folder to ${branch.name}`
							: `Pushes your work to ${branch.name}${branch.from ? ` (from ${branch.from})` : ""}`}
						{branch.trackedChanged.length
							? `, with ${branch.trackedChanged.length} uncommitted ${branch.trackedChanged.length === 1 ? "change" : "changes"}`
							: ""}
						. Your working tree and branch are not touched.
					</li>
				) : null}
			</ul>
			{untracked.length ? (
				<fieldset className="desktop-handoff-choice">
					<label>
						<input
							type="checkbox"
							checked={choices.pushUntracked}
							onChange={(event) =>
								onChoices({
									...choices,
									pushUntracked: event.target.checked,
									allowPublic: event.target.checked && choices.allowPublic,
								})
							}
						/>
						Also push {untracked.length} untracked{" "}
						{untracked.length === 1 ? "file" : "files"}
					</label>
					<details>
						<summary>Show files</summary>
						<ul className="desktop-handoff-files">
							{untracked.slice(0, 50).map((file) => (
								<li key={file}>{file}</li>
							))}
							{untracked.length > 50 ? (
								<li>… and {untracked.length - 50} more</li>
							) : null}
						</ul>
					</details>
					{choices.pushUntracked && mayBePublic ? (
						<label>
							<input
								type="checkbox"
								checked={choices.allowPublic}
								onChange={(event) =>
									onChoices({ ...choices, allowPublic: event.target.checked })
								}
							/>
							{branch?.visibility === "public"
								? "The repository is public: push them there anyway"
								: "The repository may be public: push them anyway"}
						</label>
					) : null}
				</fieldset>
			) : null}
			{plan.secretNames.length ? (
				<fieldset className="desktop-handoff-choice">
					<legend>
						Upload these .env values as project secrets (only the ones the cloud
						agent needs):
					</legend>
					{plan.secretNames.map((name) => (
						<label key={name}>
							<input
								type="checkbox"
								checked={choices.secretNames.includes(name)}
								onChange={(event) => toggleSecret(name, event.target.checked)}
							/>
							<code>{name}</code>
						</label>
					))}
				</fieldset>
			) : null}
			{blocker ? <p className="desktop-handoff-blocker">{blocker}</p> : null}
			<div className="desktop-handoff-actions">
				<button
					type="button"
					className="desktop-handoff-secondary"
					onClick={onBack}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					Sessions
				</button>
				{target.kind !== "project" ? (
					<button
						type="button"
						className="desktop-handoff-secondary"
						onClick={onRecheck}
					>
						Check again
					</button>
				) : null}
				<button
					type="button"
					className="desktop-handoff-primary"
					disabled={blocker !== null}
					onClick={onRun}
				>
					<Cloud size={14} aria-hidden="true" />
					Continue in the cloud
				</button>
			</div>
		</div>
	);
}

function doneNote(pushed: number, branch: string) {
	return pushed
		? `Pushed ${pushed} ${pushed === 1 ? "file" : "files"} to ${branch}. The chat is ready in the cloud.`
		: `Pushed to ${branch}. The chat is ready in the cloud.`;
}

function messageOf(error: unknown, fallback: string) {
	const message = error instanceof Error ? error.message : "";
	// Electron prefixes errors thrown in the main process.
	return (
		message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") ||
		fallback
	);
}
