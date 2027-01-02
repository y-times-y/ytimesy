import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import "./setup-options.css";
import { Check, KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import type { RepositoryChoice } from "#/domain/projects";
import { ContinueSessionCard } from "../local-import/continue-session-card";
import { useGithubConnectionNotice } from "../projects/github-connection-notice";
import {
	type GithubRepositories,
	githubReady,
	useConnectGithub,
} from "../projects/use-connect-github";
import { ChatgptSignIn, DeviceCodeHint } from "../sessions/chatgpt-sign-in";
import { ClaudeSetupTokenSignIn } from "../sessions/claude-setup-token-sign-in";
import { ModelConnections } from "../sessions/model-connections";
import { getModelConnections } from "../sessions/model-connections.fn";
import { SubscriptionMark } from "../sessions/subscription-mark";
import { XaiSubscriptionSignIn } from "../sessions/xai-subscription-sign-in";
import { GithubMark } from "../workspace/github-mark";

/** Every action inside an option: the same height, size and weight as the sign-in buttons. */
export const ACTION = "h-7 px-2.5 text-xs! font-medium!";

/** One row of a step: a mark, a name with a line under it, and its control. */
export function Option({
	mark,
	title,
	line,
	done,
	children,
}: {
	mark: React.ReactNode;
	title: string;
	line: React.ReactNode;
	done?: boolean;
	children: React.ReactNode;
}) {
	return (
		<div data-done={done || undefined} className="setup-option">
			<span className="setup-option-mark">{mark}</span>
			<div className="setup-option-text">
				<span className="setup-option-title">{title}</span>
				<div className="setup-option-line">{line}</div>
			</div>
			<div className="setup-option-control">
				{done ? (
					<Check size={15} strokeWidth={2.6} aria-label="Connected" />
				) : (
					children
				)}
			</div>
		</div>
	);
}

/**
 * Choose where chats run: a ChatGPT, Claude or Grok subscription, or an API
 * key. Claude and Grok show while their launch switches are on.
 */
export function ModelOptions({
	ready: readyAtLoad,
	xaiSubscription = false,
	claudeSubscription = false,
	continueOnConnect = false,
	onDone,
}: {
	ready: boolean;
	xaiSubscription?: boolean;
	claudeSubscription?: boolean;
	/** A message waits for this: go on by itself once something is connected. */
	continueOnConnect?: boolean;
	/** Continue, or Later: the next thing to do. */
	onDone: () => void;
}) {
	const readConnections = useServerFn(getModelConnections);
	const [chatgpt, setChatgpt] = useState(false);
	const [claude, setClaude] = useState(false);
	const [grok, setGrok] = useState(false);
	const [addingKey, setAddingKey] = useState(false);
	const connections = useQuery({
		queryKey: ["model-connections"],
		queryFn: () => readConnections(),
	});
	const keySaved = (connections.data ?? []).some((row) => !row.subscription);
	const ready = readyAtLoad || chatgpt || claude || grok || keySaved;
	// Only what is connected here counts: a key saved before did not let the message go.
	const hadKey = useRef<boolean | null>(null);
	if (hadKey.current === null && connections.data) hadKey.current = keySaved;
	const connectedHere =
		chatgpt || claude || grok || (hadKey.current === false && keySaved);
	const done = useRef(onDone);
	done.current = onDone;
	useEffect(() => {
		if (continueOnConnect && connectedHere) done.current();
	}, [continueOnConnect, connectedHere]);
	return (
		<div className="flex flex-col gap-3">
			<div className="setup-options">
				<Option
					mark={<SubscriptionMark brand="codex" size={24} />}
					title="ChatGPT"
					line={<DeviceCodeHint />}
					done={chatgpt}
				>
					<ChatgptSignIn
						label="Connect"
						showHint={false}
						onConnected={() => setChatgpt(true)}
					/>
				</Option>
				{claudeSubscription ? (
					<Option
						mark={<SubscriptionMark brand="claude" size={24} />}
						title="Claude"
						line="Pro or Max plan"
						done={claude}
					>
						<ClaudeSetupTokenSignIn onConnected={() => setClaude(true)} />
					</Option>
				) : null}
				{xaiSubscription ? (
					<Option
						mark={<SubscriptionMark brand="grok" size={24} />}
						title="Grok"
						line="SuperGrok or X subscription"
						done={grok}
					>
						<XaiSubscriptionSignIn
							label="Connect"
							onConnected={() => setGrok(true)}
						/>
					</Option>
				) : null}
				<Option
					mark={<KeyRound size={18} strokeWidth={1.7} />}
					title="API key"
					line="OpenAI, Anthropic, Google, xAI or OpenRouter"
					done={keySaved}
				>
					{keySaved ? (
						<span className="text-xs text-muted-foreground">Key saved</span>
					) : (
						<Button
							type="button"
							size="sm"
							variant="outline"
							className={ACTION}
							aria-expanded={addingKey}
							onClick={() => setAddingKey((open) => !open)}
						>
							Add a key
						</Button>
					)}
				</Option>
			</div>
			{addingKey ? <ModelConnections startAdding /> : null}
			<div
				className="flex items-center gap-2"
				hidden={continueOnConnect && !ready}
			>
				<Button
					type="button"
					size="sm"
					className={ACTION}
					disabled={!ready}
					onClick={onDone}
				>
					Continue
				</Button>
				{ready ? null : (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className={ACTION}
						onClick={onDone}
					>
						Later
					</Button>
				)}
				<p className="ml-auto text-[0.6875rem] text-muted-foreground">
					Nothing falls back to paid inference.
				</p>
			</div>
		</div>
	);
}

/** One press: GitHub's own pages link the account and install the app, then come back. */
export function GithubOptions({
	checking,
	data,
}: {
	/** What is connected is still being read. */
	checking: boolean;
	data: GithubRepositories | undefined;
}) {
	const [notice] = useGithubConnectionNotice();
	const connect = useConnectGithub(data);
	return (
		<div className="flex flex-col gap-2">
			{notice ? <p role="alert">{notice}</p> : null}
			{connect.error ? <p role="alert">{connect.error.message}</p> : null}
			<Option
				mark={<GithubMark size={16} />}
				title="GitHub"
				line="You choose the repositories ytimesy may use."
				done={githubReady(data)}
			>
				<Button
					type="button"
					size="sm"
					className={ACTION}
					disabled={checking || connect.isPending}
					onClick={() => connect.mutate()}
				>
					{connect.isPending ? "Opening GitHub…" : "Connect GitHub"}
				</Button>
			</Option>
		</div>
	);
}

/** Optional: the same import card as Settings > Import; skipping never waits on it. */
export function SessionsOptions({ onSkip }: { onSkip: () => void }) {
	return (
		<div className="flex flex-col gap-3">
			<ContinueSessionCard githubConnected heading={false} />
			<div>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					className={ACTION}
					onClick={onSkip}
					title="Skip or finish later: import any time from Settings > Import."
				>
					Skip for now
				</Button>
			</div>
		</div>
	);
}

export type { RepositoryChoice };
