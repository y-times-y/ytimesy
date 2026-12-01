import "./local-devices.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, Folder, Laptop, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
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
import { pairLocalDeviceFn, renewLocalDeviceFn } from "./local-devices.fn";
import { DEVICES_KEY } from "./use-computers";

/** Renew the computer's identity when less than this is left of it. */
const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

export function defaultComputerName(platform: string | undefined) {
	if (platform === "darwin") return "My Mac";
	if (platform === "win32") return "My Windows PC";
	return "My computer";
}

/** Whether the computer's identity should be renewed now. */
export function shouldRenewLocalDevice(
	state: Pick<LocalChatsState, "paired" | "expiresAt"> | null,
	now: number,
) {
	return Boolean(
		state?.paired &&
			state.expiresAt !== null &&
			state.expiresAt - now < RENEW_BEFORE_MS,
	);
}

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
export function LocalComputerSetup({ state }: { state: LocalChatsState }) {
	const blocker = localStartBlocker(state);
	return (
		<TooltipProvider>
			<div className="local-setup" data-kind="local-setup">
				{state.git === null ? <GitMissing state={state} /> : null}
				<ComputerCard state={state} />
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

/** The computer itself: its name and Turn on; once on, its status and Turn off. */
function ComputerCard({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const queryClient = useQueryClient();
	const pair = useServerFn(pairLocalDeviceFn);
	const renew = useServerFn(renewLocalDeviceFn);
	const [name, setName] = useState(() => defaultComputerName(bridge?.platform));
	const pairing = useMutation({
		mutationFn: async () => {
			const local = bridge?.local;
			if (!local) throw new Error("Open ytimesy in the desktop app.");
			const paired = await pair({
				data: {
					name: name.trim() || defaultComputerName(bridge.platform),
					platform: bridge.platform,
					version: bridge.appVersion,
				},
			});
			return local.pair(paired);
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	const unpairing = useMutation({
		mutationFn: async () => {
			await bridge?.local?.unpair();
		},
	});
	// The identity lasts 30 days: renewed quietly while the app is open.
	const renewing = useRef(false);
	useEffect(() => {
		const local = bridge?.local;
		if (!local || !state.deviceId || renewing.current) return;
		if (!shouldRenewLocalDevice(state, Date.now())) return;
		renewing.current = true;
		renew({ data: { deviceId: state.deviceId } })
			.then((next) => local.pair(next))
			.catch(() => undefined)
			.finally(() => {
				renewing.current = false;
			});
	}, [bridge, renew, state]);
	return (
		<Option
			mark={<Laptop size={18} strokeWidth={1.7} />}
			title="This computer"
			line={
				state.paired
					? computerStatusLine(state)
					: (state.message ?? "Name it, then turn it on.")
			}
			done={state.paired}
		>
			{state.paired ? (
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className={`${ACTION} -ml-2.5`}
						disabled={unpairing.isPending}
						onClick={() => unpairing.mutate()}
					>
						Turn off
					</Button>
					{state.message ? (
						<span className="local-quiet">{state.message}</span>
					) : null}
				</div>
			) : (
				<form
					className="flex items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						pairing.mutate();
					}}
				>
					<Input
						aria-label="Computer name"
						className="max-w-56 text-xs"
						value={name}
						maxLength={120}
						onChange={(event) => setName(event.target.value)}
					/>
					<Button
						type="submit"
						size="sm"
						className={ACTION}
						disabled={pairing.isPending}
					>
						{pairing.isPending ? "Turning on…" : "Turn on"}
					</Button>
				</form>
			)}
			{pairing.error ? (
				<p role="alert" className="local-error">
					{pairing.error.message}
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
