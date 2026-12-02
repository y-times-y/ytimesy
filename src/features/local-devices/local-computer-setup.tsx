import "./local-devices.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, Folder, Laptop, X } from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "#/components/ui/tooltip";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import {
	LOCAL_CHAT_WARNING,
	LOCAL_CHAT_WARNING_TOOLTIP,
} from "#/domain/local-copy";
import {
	CLAUDE_CODE_INSTALL_URL,
	gitInstallHelp,
} from "#/domain/local-requirements";
import type { LocalProvider } from "#/domain/local-route";
import {
	computerStatusLine,
	folderLabel,
	type LocalSetupCard,
	localSetupCards,
	localStartBlocker,
	middleTruncate,
} from "#/domain/local-setup-view";
import { ACTION, Option } from "../onboarding/setup-options";
import { ModelProviderLogo } from "../sessions/model-provider-logo";
import { SubscriptionMark } from "../sessions/subscription-mark";
import { defaultComputerName } from "./computer-name";
import { pairLocalDeviceFn, setRemoteStartsFn } from "./local-devices.fn";
import { DEVICES_KEY } from "./use-computers";

/** The switch's tooltip: what it allows, and where it can be turned on. */
const REMOTE_STARTS_TOOLTIP =
	"Lets the web app, your phone and your other computers start chats here. They can run code on this computer, in the folders you picked. Off: only this app starts chats here. It can be turned on only in the app on this computer.";

const KEY_LABEL: Record<string, string> = {
	anthropic: "Anthropic",
	openai: "OpenAI",
	google: "Google",
	openrouter: "OpenRouter",
	xai: "Grok (xAI key)",
};
const API_KEY_PROVIDERS: LocalProvider[] = [
	"openai",
	"anthropic",
	"google",
	"openrouter",
];

const open = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/**
 * Setting up this computer for local chats, laid out like the cloud's model
 * step: the computer, a grid of ways to run chats here, the project folders,
 * and one button to start. Used as the body of Settings › This computer.
 */
export function LocalComputerSetup({
	state,
	device,
}: {
	state: LocalChatsState;
	device?: ThisComputerListing | undefined;
}) {
	const blocker = localStartBlocker(state);
	return (
		<TooltipProvider>
			<div className="local-setup" data-kind="local-setup">
				{state.git === null ? <GitMissing state={state} /> : null}
				<ComputerCard state={state} device={device} />
				<div className="local-steps" data-off={state.paired ? undefined : ""}>
					{state.paired ? null : (
						<p className="local-quiet">Turn on this computer first.</p>
					)}
					<LocalModelCards state={state} />
					<ProjectCard folders={state.folders} />
				</div>
				{state.keychain === "none" ? (
					<p className="local-quiet" role="note">
						No system keyring here, so keys are saved obfuscated, not encrypted.
					</p>
				) : null}
				<div className="local-footer">
					<span title={blocker ?? undefined}>
						<Button
							type="button"
							size="sm"
							className={ACTION}
							disabled={blocker !== null}
							onClick={() => window.location.assign("/")}
						>
							Start a chat on this computer
						</Button>
					</span>
					<p
						className="local-quiet"
						title={
							blocker && state.paired ? undefined : LOCAL_CHAT_WARNING_TOOLTIP
						}
					>
						{blocker && state.paired
							? blocker
							: `${LOCAL_CHAT_WARNING} Your history stays in your account.`}
					</p>
				</div>
			</div>
		</TooltipProvider>
	);
}

/** What the server lists for this computer (name and its remote-starts setting). */
export type ThisComputerListing = {
	readonly id: string;
	readonly name: string;
	readonly remoteStarts: boolean;
};

/**
 * The computer itself: its name and status. It is paired by itself
 * (this-computer.tsx), so there is no step to turn on; the one setting is
 * whether the person's other devices may start chats here. Turn off is an
 * advanced choice and is remembered.
 */
function ComputerCard({
	state,
	device,
}: {
	state: LocalChatsState;
	device: ThisComputerListing | undefined;
}) {
	const bridge = desktopBridge();
	const queryClient = useQueryClient();
	const pair = useServerFn(pairLocalDeviceFn);
	const setRemoteStarts = useServerFn(setRemoteStartsFn);
	const turningOn = useMutation({
		mutationFn: async () => {
			const local = bridge?.local;
			if (!local) throw new Error("Open ytimesy in the desktop app.");
			const paired = await pair({
				data: {
					name: defaultComputerName(bridge.platform),
					platform: bridge.platform,
					version: bridge.appVersion,
				},
			});
			return local.pair(paired);
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	const turningOff = useMutation({
		mutationFn: async () => {
			const local = bridge?.local;
			// An older app has no remembered choice: its unpair is the same step.
			if (local?.turnOff) await local.turnOff();
			else await local?.unpair();
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	const remote = useMutation({
		mutationFn: async (allowed: boolean) => {
			if (!state.deviceId) return;
			await setRemoteStarts({ data: { deviceId: state.deviceId, allowed } });
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	return (
		<Option
			mark={<Laptop size={18} strokeWidth={1.7} />}
			title={device?.name ?? "This computer"}
			line={
				state.paired
					? computerStatusLine(state)
					: state.autoPair === true
						? (state.message ?? "Connecting…")
						: (state.message ?? "Off.")
			}
			done={state.paired}
		>
			{state.paired ? (
				<div className="flex flex-col gap-2">
					<Tooltip>
						<TooltipTrigger asChild>
							<label className="flex items-center gap-2 text-xs">
								<Switch
									size="sm"
									checked={device?.remoteStarts ?? false}
									disabled={!device || remote.isPending}
									aria-label="Let my other devices start chats here"
									onCheckedChange={(allowed) => remote.mutate(allowed)}
								/>
								Let my other devices start chats here
							</label>
						</TooltipTrigger>
						<TooltipContent>{REMOTE_STARTS_TOOLTIP}</TooltipContent>
					</Tooltip>
					{remote.error ? (
						<p role="alert" className="local-error">
							{remote.error.message}
						</p>
					) : null}
					{state.message ? (
						<span className="local-quiet">{state.message}</span>
					) : null}
					<details className="local-advanced">
						<summary className="local-quiet cursor-pointer">Advanced</summary>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className={`${ACTION} -ml-2.5`}
							disabled={turningOff.isPending}
							title="Stops chats on this computer until you turn it on again."
							onClick={() => turningOff.mutate()}
						>
							Turn off
						</Button>
					</details>
				</div>
			) : state.autoPair === true ? null : (
				<Button
					type="button"
					size="sm"
					className={ACTION}
					disabled={turningOn.isPending}
					onClick={() => turningOn.mutate()}
				>
					{turningOn.isPending ? "Turning on…" : "Turn on"}
				</Button>
			)}
			{turningOn.error ? (
				<p role="alert" className="local-error">
					{turningOn.error.message}
				</p>
			) : null}
		</Option>
	);
}

/** The cloud's model cards, for this computer: one card per way to run chats. */
function LocalModelCards({ state }: { state: LocalChatsState }) {
	const [keys, setKeys] = useState<"grok" | "api-key" | null>(null);
	const toggle = (which: "grok" | "api-key") =>
		setKeys((current) => (current === which ? null : which));
	return (
		<div className="flex flex-col gap-3">
			<div className="grid gap-2 sm:grid-cols-2">
				{localSetupCards(state).map((card) => (
					<Option
						key={card.key}
						mark={<CardMark card={card} />}
						title={card.title}
						line={cardLine(card)}
						done={card.done}
					>
						<CardAction
							card={card}
							keysOpen={keys === card.key}
							onKeys={() => toggle(card.key as "grok" | "api-key")}
							signIn={state.codexSignIn}
						/>
					</Option>
				))}
			</div>
			{keys ? (
				<ul className="settings-group local-keys">
					{(keys === "grok" ? (["xai"] as const) : API_KEY_PROVIDERS).map(
						(provider) => (
							<ProviderKeyRow
								key={provider}
								provider={provider}
								saved={state.providers.includes(provider)}
							/>
						),
					)}
				</ul>
			) : null}
		</div>
	);
}

function cardLine(card: LocalSetupCard) {
	if (card.action === "use-codex-cli")
		return "Signed in with the Codex CLI on this computer.";
	if (card.action === "use-env-key")
		return "An xAI key is set on this computer.";
	return card.line;
}

function CardMark({ card }: { card: LocalSetupCard }) {
	if (card.key === "claude-code")
		return <SubscriptionMark brand="claude" size={20} />;
	if (card.key === "codex") return <SubscriptionMark brand="codex" size={20} />;
	if (card.key === "grok") return <SubscriptionMark brand="grok" size={20} />;
	return API_KEY_PROVIDERS.map((provider) => (
		<ModelProviderLogo key={provider} provider={provider} size={15} />
	));
}

function CardAction({
	card,
	keysOpen,
	onKeys,
	signIn,
}: {
	card: LocalSetupCard;
	keysOpen: boolean;
	onKeys: () => void;
	signIn: LocalChatsState["codexSignIn"];
}) {
	const local = desktopBridge()?.local;
	const takeLogin = local?.useLogin;
	const [checking, setChecking] = useState(false);
	const act = useMutation({
		mutationFn: async (run: () => Promise<unknown> | undefined) => {
			await run();
		},
	});
	const button = (
		label: string,
		onClick: () => void,
		options: {
			variant?: "outline" | "ghost" | "default";
			disabled?: boolean;
		} = {},
	) => (
		<Button
			type="button"
			size="sm"
			variant={options.variant ?? "outline"}
			className={ACTION}
			disabled={options.disabled}
			onClick={onClick}
		>
			{label}
		</Button>
	);
	const error = act.error ? (
		<p role="alert" className="local-error">
			{act.error.message}
		</p>
	) : null;
	switch (card.action) {
		case "install":
			return (
				<div className="flex flex-wrap gap-2">
					{button("How to install", () => open(CLAUDE_CODE_INSTALL_URL))}
					{local?.checkClaudeCode ? (
						<RecheckButton checking={checking} setChecking={setChecking} />
					) : null}
				</div>
			);
		case "check":
			return local?.checkClaudeCode ? (
				<RecheckButton
					checking={checking}
					setChecking={setChecking}
					label="Check again"
				/>
			) : (
				<span className="local-quiet">Found</span>
			);
		case "sign-in":
			return (
				<>
					{button(
						"Sign in with ChatGPT",
						() => act.mutate(() => local?.codexSignIn?.()),
						{ disabled: !local?.codexSignIn || act.isPending },
					)}
					{signIn?.status === "failed" ? (
						<p role="alert" className="local-error">
							{signIn.message}
						</p>
					) : null}
					{error}
				</>
			);
		case "waiting":
			return signIn?.status === "pending" ? (
				<p className="local-quiet" data-kind="codex-code-line">
					Enter <strong data-kind="codex-code">{signIn.userCode}</strong> at{" "}
					<a href={signIn.verificationUrl} target="_blank" rel="noreferrer">
						{signIn.verificationUrl.replace(/^https:\/\//, "")}
					</a>
					.
				</p>
			) : null;
		case "sign-out":
			return button(
				"Sign out",
				() => act.mutate(() => local?.codexSignOut?.()),
				{ variant: "ghost", disabled: act.isPending },
			);
		case "use-codex-cli":
		case "use-env-key":
			return (
				<>
					{button(
						act.isPending ? "Using…" : "Use it",
						() => {
							const source = card.use;
							if (source) act.mutate(() => takeLogin?.(source));
						},
						{ variant: "default", disabled: !takeLogin || act.isPending },
					)}
					{error}
				</>
			);
		case "add-key":
			return (
				<>
					{card.note ? <p className="local-quiet">{card.note}</p> : null}
					<div className="mt-1.5">
						{card.done
							? button("Replace or remove", onKeys, { variant: "outline" })
							: button(card.key === "grok" ? "Add key" : "Add a key", onKeys)}
					</div>
					<span className="sr-only" aria-live="polite">
						{keysOpen ? "Key fields open" : ""}
					</span>
				</>
			);
	}
}

function RecheckButton({
	checking,
	setChecking,
	label = "Check",
}: {
	checking: boolean;
	setChecking: (value: boolean) => void;
	label?: string;
}) {
	return (
		<Button
			type="button"
			size="sm"
			variant="outline"
			className={ACTION}
			disabled={checking}
			onClick={() => {
				setChecking(true);
				void desktopBridge()
					?.local?.checkClaudeCode?.()
					.finally(() => setChecking(false));
			}}
		>
			{checking ? "Checking…" : label}
		</Button>
	);
}

/** A key kept in this computer's keychain: add, replace or remove. */
function ProviderKeyRow({
	provider,
	saved,
}: {
	provider: LocalProvider;
	saved: boolean;
}) {
	const [key, setKey] = useState("");
	const [editing, setEditing] = useState(!saved);
	const saving = useMutation({
		mutationFn: async (next: string | null) => {
			await desktopBridge()?.local?.setModelKey(provider, next);
		},
		onSuccess: () => {
			setKey("");
			setEditing(false);
		},
	});
	return (
		<li className="settings-row">
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<ModelProviderLogo
						provider={provider === "xai" ? "xai" : provider}
						size={15}
					/>
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{KEY_LABEL[provider]}</span>
					<span className="settings-row-meta">
						{saved ? "Saved in this computer's keychain" : "No key"}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{editing ? (
					<form
						className="settings-row-actions"
						onSubmit={(event) => {
							event.preventDefault();
							if (key.trim()) saving.mutate(key.trim());
						}}
					>
						<input
							type="password"
							className="settings-input"
							autoComplete="off"
							aria-label={`${KEY_LABEL[provider]} API key`}
							placeholder="API key"
							value={key}
							onChange={(event) => setKey(event.target.value)}
						/>
						<button
							type="submit"
							className="settings-primary"
							disabled={!key.trim() || saving.isPending}
						>
							Save
						</button>
						{saved ? (
							<button
								type="button"
								className="settings-secondary"
								onClick={() => setEditing(false)}
							>
								Cancel
							</button>
						) : null}
					</form>
				) : (
					<>
						<button
							type="button"
							className="settings-secondary"
							onClick={() => setEditing(true)}
						>
							Replace
						</button>
						<button
							type="button"
							className="settings-danger"
							disabled={saving.isPending}
							onClick={() => saving.mutate(null)}
						>
							Remove
						</button>
					</>
				)}
			</div>
			{saving.error ? <p role="alert">{saving.error.message}</p> : null}
		</li>
	);
}

/** The folders this computer offers for chats. */
function ProjectCard({ folders }: { folders: readonly string[] }) {
	const adding = useMutation({
		mutationFn: async () => {
			await desktopBridge()?.local?.addFolder();
		},
	});
	return (
		<Option
			mark={<Folder size={18} strokeWidth={1.7} />}
			title="Project"
			line={
				folders.length === 0
					? "Pick a folder for local chats to work in."
					: "Each chat works in its own copy of the folder."
			}
			done={folders.length > 0}
		>
			{folders.length > 0 ? (
				<ul className="local-folders">
					{folders.map((folder) => (
						<li key={folder} className="local-folder">
							<span className="local-folder-text" title={folder}>
								<span className="local-folder-name">{folderLabel(folder)}</span>
								<span className="local-folder-path">
									{middleTruncate(folder, 46)}
								</span>
							</span>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										size="icon-sm"
										variant="ghost"
										aria-label={`Remove ${folderLabel(folder)}`}
										onClick={() =>
											void desktopBridge()?.local?.removeFolder(folder)
										}
									>
										<X size={14} />
									</Button>
								</TooltipTrigger>
								<TooltipContent>Remove folder</TooltipContent>
							</Tooltip>
						</li>
					))}
				</ul>
			) : null}
			{adding.error ? (
				<p role="alert" className="local-error">
					{adding.error.message}
				</p>
			) : null}
			<Button
				type="button"
				size="sm"
				variant="outline"
				className={ACTION}
				disabled={adding.isPending}
				onClick={() => adding.mutate()}
			>
				Add project folder
			</Button>
		</Option>
	);
}

/** Local chats need Git (each chat works in its own copy of the folder). */
function GitMissing({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const git = gitInstallHelp(bridge?.platform ?? "linux");
	return (
		<div className="local-warning" data-kind="git-missing">
			<CircleAlert size={16} aria-hidden="true" className="shrink-0" />
			<div className="min-w-0 flex-1">
				<p className="text-xs font-medium">Git not found</p>
				<p className="text-[0.6875rem] leading-snug text-muted-foreground">
					{git.hint}
					{bridge?.platform === "win32" && state.gitBash === false
						? " Git Bash is also needed: install Git for Windows with its default options."
						: ""}
				</p>
			</div>
			<Button
				type="button"
				size="sm"
				variant="outline"
				className={ACTION}
				onClick={() => open(git.url)}
			>
				Get Git
			</Button>
		</div>
	);
}
