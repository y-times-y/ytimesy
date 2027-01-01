import { shownError } from "#/lib/shown-error";
import "./local-devices.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, Folder, Laptop, Plus } from "lucide-react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { toast } from "sonner";
import { turnOnComputer } from "#/domain/auto-pair";
import { ONLY_CLAUDE_UPDATES } from "#/domain/cli-tools-view";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import {
	LOCAL_CHAT_WARNING,
	LOCAL_CHAT_WARNING_TOOLTIP,
	localHistoryCopy,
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
import { ModelProviderLogo } from "../sessions/model-provider-logo";
import { SubscriptionMark } from "../sessions/subscription-mark";
import { SettingsSwitch } from "../workspace/settings-switch";
import { defaultComputerName } from "./computer-name";
import { GrokSignInCode, useGrokSignIn } from "./grok-sign-in";
import {
	pairLocalDeviceFn,
	renewLocalDeviceFn,
	setRemoteReadsFn,
	setRemoteStartsFn,
} from "./local-devices.fn";
import { DEVICES_KEY } from "./use-computers";

// Loaded only here, inside the desktop app's Settings: the entry bundle never carries it.
const CliToolsSection = lazy(() => import("./cli-tools-section"));
const AppUpdatesSection = lazy(() => import("./app-updates-section"));
const ComputerUseSection = lazy(() => import("./computer-use-section"));

/** The switch's tooltip: what it allows, and where it can be turned on. */
const REMOTE_STARTS_TOOLTIP =
	"Lets the web app, your phone and your other computers start new chats here. They can run code on this computer, in the folders you picked. Off: they can still message chats already here; only this app starts new ones. It can be turned on only in the app on this computer.";

const USE_CHATS_TOOLTIP =
	"Devices signed in to your account see the chats on this computer and can message them. Off: none of them can. It can be turned on only in the app on this computer.";
const ASK_FIRST_TOOLTIP =
	"This computer asks once for each new browser or phone. No answer within a minute is a no.";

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

/** What the server lists for this computer (its name, and what other devices may do here). */
export type ThisComputerListing = {
	readonly id: string;
	readonly name: string;
	readonly remoteStarts: boolean;
	readonly remoteReads: boolean;
};

/** A section head like every other settings tab: a title and one short line. */
function Head({
	title,
	description,
	details,
}: {
	title: string;
	description?: string;
	details?: string;
}) {
	return (
		<header className="settings-section-head">
			<div>
				<h3>{title}</h3>
				{description ? <p title={details}>{description}</p> : null}
			</div>
		</header>
	);
}

/**
 * Settings > This computer, laid out like the other tabs: the computer, the
 * models it can run, and the project folders, each a section of list rows.
 */
export function LocalComputerSetup({
	state,
	device,
	contentHome,
}: {
	state: LocalChatsState;
	device?: ThisComputerListing | undefined;
	/** Where new chats keep their history; unset until the computer listing has answered (no claim before then). */
	contentHome?: "account" | "device";
}) {
	const blocker = localStartBlocker(state);
	const history = contentHome ? localHistoryCopy(contentHome) : null;
	const off = state.paired ? undefined : "";
	return (
		<div className="local-setup" data-kind="local-setup">
			<ComputerSection state={state} device={device} />
			<section className="settings-section" data-off={off}>
				<Head
					title="Models on this computer"
					description={
						state.paired
							? "What chats here can run on."
							: "Turn on this computer first."
					}
				/>
				<ModelRows state={state} />
			</section>
			{desktopBridge()?.local?.cliTools ? (
				<Suspense fallback={<CliToolsPlaceholder />}>
					<CliToolsSection computer={state} />
				</Suspense>
			) : null}
			{desktopBridge()?.computer ? (
				<Suspense fallback={null}>
					<ComputerUseSection />
				</Suspense>
			) : null}
			{desktopBridge()?.updates ? (
				<Suspense fallback={null}>
					<AppUpdatesSection />
				</Suspense>
			) : null}
			<ProjectsSection folders={state.folders} off={off} />
			{state.keychain === "none" ? (
				<p className="local-quiet" role="note">
					No system keyring here, so keys are saved obfuscated, not encrypted.
				</p>
			) : null}
			<div className="local-footer">
				<span title={blocker ?? undefined}>
					<button
						type="button"
						className="settings-primary"
						disabled={blocker !== null}
						onClick={() => window.location.assign("/")}
					>
						Start a chat on this computer
					</button>
				</span>
				<p
					className="local-quiet"
					title={
						blocker && state.paired
							? undefined
							: history
								? `${LOCAL_CHAT_WARNING_TOOLTIP} ${history.detail}`
								: LOCAL_CHAT_WARNING_TOOLTIP
					}
				>
					{blocker && state.paired
						? blocker
						: history
							? `${LOCAL_CHAT_WARNING} ${history.line}`
							: LOCAL_CHAT_WARNING}
				</p>
			</div>
		</div>
	);
}

/**
 * The computer itself: its name and status. It is paired by itself
 * (this-computer.tsx), so there is no step to turn on; the settings are what
 * the person's other devices may do here. Turn off is an
 * advanced choice and is remembered.
 */
function ComputerSection({
	state,
	device,
}: {
	state: LocalChatsState;
	device: ThisComputerListing | undefined;
}) {
	const bridge = desktopBridge();
	const queryClient = useQueryClient();
	const pair = useServerFn(pairLocalDeviceFn);
	const renew = useServerFn(renewLocalDeviceFn);
	const setRemoteReads = useServerFn(setRemoteReadsFn);
	const setRemoteStarts = useServerFn(setRemoteStartsFn);
	const turningOn = useMutation({
		mutationFn: async () => {
			const local = bridge?.local;
			if (!local) throw new Error("Open ytimesy in the desktop app.");
			// The same computer comes back when the server still has it: its
			// chats and its Super agent stay, and no second computer is added.
			return turnOnComputer(state.lastDeviceId ?? null, {
				renew: (deviceId) =>
					renew({
						data: {
							deviceId,
							...(state.computerKey ? { computerKey: state.computerKey } : {}),
						},
					}),
				pairNew: () =>
					pair({
						data: {
							name: defaultComputerName(bridge.platform),
							platform: bridge.platform,
							version: bridge.appVersion,
							...(state.computerKey ? { computerKey: state.computerKey } : {}),
						},
					}),
				pair: (pairing) => local.pair(pairing),
			});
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
	const access = useMutation({
		mutationFn: async (allowed: boolean) => {
			if (!state.deviceId) return;
			const setHere = bridge?.local?.setChatAccess;
			// Off is true here first, whatever the network does; on needs both.
			if (!allowed) await setHere?.({ allowed });
			await setRemoteReads({ data: { deviceId: state.deviceId, allowed } });
			if (allowed) await setHere?.({ allowed });
		},
		onSettled: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	const asking = useMutation({
		mutationFn: async (askFirst: boolean) => {
			await bridge?.local?.setChatAccess?.({ askFirst });
		},
	});
	const othersAllowed =
		device?.remoteReads !== false && state.chatAccess?.allowed !== false;
	const status = state.paired
		? [computerStatusLine(state), state.message].filter(Boolean).join(" · ")
		: state.autoPair === true
			? (state.message ?? "Connecting…")
			: (state.message ?? "Off.");
	return (
		<section className="settings-section">
			<Head title="Computer" />
			<ul className="settings-group">
				{state.git === null ? <GitMissingRow state={state} /> : null}
				<li className="settings-row" aria-label="This computer">
					<div className="settings-row-main">
						<span className="settings-row-icon">
							<Laptop size={16} strokeWidth={1.7} />
						</span>
						<div className="settings-row-text">
							<span className="settings-row-title">
								{device?.name ?? "This computer"}
							</span>
							<span className="settings-row-meta" title={status}>
								{status}
							</span>
						</div>
					</div>
					<div className="settings-row-actions">
						{state.paired ? (
							<span className="settings-badge" data-tone="ok">
								Connected
							</span>
						) : state.autoPair === true ? null : (
							<button
								type="button"
								className="settings-primary"
								disabled={turningOn.isPending}
								onClick={() => turningOn.mutate()}
							>
								{turningOn.isPending ? "Turning on…" : "Turn on"}
							</button>
						)}
					</div>
					{turningOn.error ? (
						<p role="alert" className="local-error">
							{shownError(turningOn.error)}
						</p>
					) : null}
				</li>
				{state.paired ? (
					<>
						<li className="settings-row">
							<div className="settings-row-text">
								<label
									htmlFor="remote-reads"
									className="settings-row-title"
									title={USE_CHATS_TOOLTIP}
								>
									Let my other devices use chats here
								</label>
								<span className="settings-row-meta" title={USE_CHATS_TOOLTIP}>
									See and message the chats on this computer.
								</span>
							</div>
							<div className="settings-row-actions">
								<SettingsSwitch
									id="remote-reads"
									size="sm"
									checked={device ? othersAllowed : undefined}
									disabled={access.isPending}
									aria-label="Let my other devices use chats here"
									onCheckedChange={(allowed) => access.mutate(allowed)}
								/>
							</div>
							{access.error ? (
								<p role="alert" className="local-error">
									{shownError(access.error)}
								</p>
							) : null}
						</li>
						{othersAllowed && state.chatAccess ? (
							<li className="settings-row">
								<div className="settings-row-text">
									<label
										htmlFor="ask-first"
										className="settings-row-title"
										title={ASK_FIRST_TOOLTIP}
									>
										Ask before a new device can use chats here
									</label>
									<span className="settings-row-meta" title={ASK_FIRST_TOOLTIP}>
										You allow each one once, on this computer.
									</span>
								</div>
								<div className="settings-row-actions">
									<SettingsSwitch
										id="ask-first"
										size="sm"
										checked={state.chatAccess.askFirst}
										disabled={asking.isPending}
										aria-label="Ask before a new device can use chats here"
										onCheckedChange={(askFirst) => asking.mutate(askFirst)}
									/>
								</div>
								{asking.error ? (
									<p role="alert" className="local-error">
										{shownError(asking.error)}
									</p>
								) : null}
							</li>
						) : null}
						<li className="settings-row">
							<div className="settings-row-text">
								<label
									htmlFor="remote-starts"
									className="settings-row-title"
									title={REMOTE_STARTS_TOOLTIP}
								>
									Let my other devices start chats here
								</label>
								<span
									className="settings-row-meta"
									title={REMOTE_STARTS_TOOLTIP}
								>
									New chats from other devices.
								</span>
							</div>
							<div className="settings-row-actions">
								<SettingsSwitch
									id="remote-starts"
									size="sm"
									checked={device ? device.remoteStarts : undefined}
									disabled={remote.isPending}
									aria-label="Let my other devices start chats here"
									onCheckedChange={(allowed) => remote.mutate(allowed)}
								/>
							</div>
							{remote.error ? (
								<p role="alert" className="local-error">
									{shownError(remote.error)}
								</p>
							) : null}
						</li>
						<li className="settings-row">
							<div className="settings-row-text">
								<span className="settings-row-title">
									Chats on this computer
								</span>
								<span className="settings-row-meta">
									Stops chats here until you turn it on again.
								</span>
							</div>
							<div className="settings-row-actions">
								<button
									type="button"
									className="settings-secondary"
									disabled={turningOff.isPending}
									title="Stops chats on this computer until you turn it on again."
									onClick={() => turningOff.mutate()}
								>
									Turn off
								</button>
							</div>
						</li>
					</>
				) : null}
			</ul>
		</section>
	);
}

/** The tools' rows' height while their code loads, so nothing moves when they appear. */
function CliToolsPlaceholder() {
	return (
		<section className="settings-section" aria-hidden="true">
			<Head title="Command line tools" description={ONLY_CLAUDE_UPDATES} />
			<ul className="settings-group">
				{(desktopBridge()?.local?.cliTools?.setAutoUpdate
					? [0, 1, 2, 3]
					: [0, 1, 2]
				).map((row) => (
					<li key={row} className="settings-row">
						<div className="settings-row-text">
							<span className="settings-row-title">&nbsp;</span>
							<span className="settings-row-meta">&nbsp;</span>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}

/** One status line, a mark, a badge or buttons: the same row as the Agents tab. */
function ModelRow({
	mark,
	title,
	meta,
	metaTitle,
	badge,
	actions,
	notes,
}: {
	mark: ReactNode;
	title: string;
	meta: string;
	metaTitle?: string;
	badge: boolean;
	actions: ReactNode;
	notes?: ReactNode;
}) {
	return (
		<li className="settings-row" aria-label={title}>
			<div className="settings-row-main">
				<span className="settings-row-icon">{mark}</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{title}</span>
					<span className="settings-row-meta" title={metaTitle ?? meta}>
						{meta}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{badge ? (
					<span className="settings-badge" data-tone="ok">
						Connected
					</span>
				) : null}
				{actions}
			</div>
			{notes}
		</li>
	);
}

/** The ways to run chats here: one row each; key rows open under theirs. */
function ModelRows({ state }: { state: LocalChatsState }) {
	const [keys, setKeys] = useState<"grok" | "api-key" | null>(null);
	const toggle = (which: "grok" | "api-key") =>
		setKeys((current) => (current === which ? null : which));
	return (
		<ul className="settings-group">
			{localSetupCards(state).flatMap((card) => [
				<ModelCard
					key={card.key}
					card={card}
					keysOpen={keys === card.key}
					onKeys={() => toggle(card.key as "grok" | "api-key")}
					signIn={state.codexSignIn}
				/>,
				...(keys === card.key
					? (card.key === "grok" ? (["xai"] as const) : API_KEY_PROVIDERS).map(
							(provider) => (
								<ProviderKeyRow
									key={provider}
									provider={provider}
									saved={state.providers.includes(provider)}
								/>
							),
						)
					: []),
			])}
		</ul>
	);
}

/** What a card says under its name, and the longer version for its tooltip. */
function cardMeta(card: LocalSetupCard): { meta: string; title?: string } {
	// A CLI login on this computer is taken into use by itself; a row that still
	// asks means it could not be read (an expired sign-in), so it says what to do.
	if (card.action === "use-codex-cli")
		return {
			meta: "Found here, but not ready. Run codex login, then Check again.",
			title: "The Codex sign-in on this computer could not be read.",
		};
	if (card.action === "use-grok-cli")
		return {
			meta: "Found here, but not ready. Run grok login, then Check again.",
			title: "The Grok sign-in on this computer could not be read.",
		};
	if (card.action === "use-env-key")
		return {
			meta: "An xAI key is set here",
			title: "An xAI key is set on this computer.",
		};
	return { meta: card.line };
}

function CardMark({ card }: { card: LocalSetupCard }) {
	if (card.key === "claude-code")
		return <SubscriptionMark brand="claude" size={18} />;
	if (card.key === "codex") return <SubscriptionMark brand="codex" size={18} />;
	if (card.key === "grok") return <SubscriptionMark brand="grok" size={18} />;
	return <ModelProviderLogo provider="openai" size={16} />;
}

function ModelCard({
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
		options: { kind?: "secondary" | "primary"; disabled?: boolean } = {},
	) => (
		<button
			type="button"
			className={`settings-${options.kind ?? "secondary"}`}
			disabled={options.disabled}
			onClick={onClick}
		>
			{label}
		</button>
	);
	const startGrok = useGrokSignIn();
	const error = act.error ? (
		<p role="alert" className="local-error">
			{shownError(act.error)}
		</p>
	) : null;
	let actions: ReactNode = null;
	let notes: ReactNode = error;
	switch (card.action) {
		case "install":
			actions = (
				<>
					{button("How to install", () => open(CLAUDE_CODE_INSTALL_URL))}
					{local?.checkClaudeCode ? (
						<RecheckButton checking={checking} setChecking={setChecking} />
					) : null}
				</>
			);
			break;
		case "check":
			actions = local?.checkClaudeCode ? (
				<RecheckButton
					checking={checking}
					setChecking={setChecking}
					label="Check again"
				/>
			) : null;
			break;
		case "sign-in":
			actions = button(
				"Sign in with ChatGPT",
				() => act.mutate(() => local?.codexSignIn?.()),
				{ disabled: !local?.codexSignIn || act.isPending },
			);
			notes = (
				<>
					{signIn?.status === "failed" ? (
						<p role="alert" className="local-error">
							{signIn.message}
						</p>
					) : null}
					{error}
				</>
			);
			break;
		case "waiting":
			actions = null;
			notes =
				signIn?.status === "pending" ? (
					<p className="settings-row-note" data-kind="codex-code-line">
						Enter <strong data-kind="codex-code">{signIn.userCode}</strong> at{" "}
						<a href={signIn.verificationUrl} target="_blank" rel="noreferrer">
							{signIn.verificationUrl.replace(/^https:\/\//, "")}
						</a>
						.
					</p>
				) : null;
			break;
		case "sign-out":
			actions = button(
				"Sign out",
				() => act.mutate(() => local?.codexSignOut?.()),
				{ disabled: act.isPending },
			);
			break;
		case "use-codex-cli":
		case "use-grok-cli":
		case "use-env-key":
			actions = button(
				act.isPending
					? "Checking…"
					: card.action === "use-env-key"
						? "Use this key"
						: "Check again",
				() => {
					const source = card.use;
					if (source) act.mutate(() => takeLogin?.(source));
				},
				{ kind: "primary", disabled: !takeLogin || act.isPending },
			);
			break;
		case "add-key":
			actions = (
				<>
					{button(
						card.done
							? "Replace or remove"
							: card.key === "grok"
								? "Add key"
								: "Add a key",
						onKeys,
					)}
					<span className="sr-only" aria-live="polite">
						{keysOpen ? "Key fields open" : ""}
					</span>
				</>
			);
			notes = (
				<>
					{card.note ? <p className="settings-row-note">{card.note}</p> : null}
					{error}
				</>
			);
			break;
	}
	const grok = card.grokSignIn;
	if (grok?.status === "pending") {
		actions = null;
		notes = (
			<div className="settings-row-note">
				<GrokSignInCode signIn={grok} />
			</div>
		);
	} else if (grok) {
		const problem =
			grok.status === "failed"
				? grok.message
				: startGrok.error
					? shownError(startGrok.error)
					: null;
		actions = (
			<>
				{button(
					startGrok.isPending ? "Starting…" : "Sign in with Grok",
					() => startGrok.mutate(),
					{ disabled: startGrok.isPending },
				)}
				{actions}
			</>
		);
		notes = (
			<>
				{problem && !startGrok.isPending ? (
					<p role="alert" className="local-error">
						{problem}
					</p>
				) : null}
				{notes}
			</>
		);
	}
	const { meta, title } = cardMeta(card);
	return (
		<ModelRow
			mark={<CardMark card={card} />}
			title={card.title}
			meta={meta}
			metaTitle={title}
			badge={card.done}
			actions={actions}
			notes={notes}
		/>
	);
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
		<button
			type="button"
			className="settings-secondary"
			disabled={checking}
			onClick={() => {
				setChecking(true);
				void desktopBridge()
					?.local?.checkClaudeCode?.()
					.finally(() => setChecking(false));
			}}
		>
			{checking ? "Checking…" : label}
		</button>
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
			{saving.error ? <p role="alert">{shownError(saving.error)}</p> : null}
		</li>
	);
}

/** The folders this computer offers for chats: a row each, then the add row. */
function ProjectsSection({
	folders,
	off,
}: {
	folders: readonly string[];
	off: string | undefined;
}) {
	const adding = useMutation({
		mutationFn: async () => {
			const picked = await desktopBridge()?.local?.addFolder();
			if (picked?.access) toast.error(picked.access.message);
		},
	});
	const removing = useMutation({
		mutationFn: async (folder: string) => {
			await desktopBridge()?.local?.removeFolder(folder);
		},
	});
	return (
		<section className="settings-section" data-off={off}>
			<Head
				title="Projects"
				description="Folders chats here can work in."
				details="Each chat works in its own copy of the folder."
			/>
			<ul className="settings-group">
				{folders.map((folder) => (
					<li
						key={folder}
						className="settings-row"
						aria-label={folderLabel(folder)}
					>
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<Folder size={16} strokeWidth={1.7} />
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">
									{folderLabel(folder)}
								</span>
								<span className="settings-row-meta" title={folder}>
									{middleTruncate(folder, 46)}
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								title="Remove folder"
								aria-label={`Remove ${folderLabel(folder)}`}
								disabled={removing.isPending}
								onClick={() => removing.mutate(folder)}
							>
								Remove
							</button>
						</div>
					</li>
				))}
				<li className="settings-row account-add-row">
					<button
						type="button"
						className="account-add"
						disabled={adding.isPending}
						onClick={() => adding.mutate()}
					>
						<Plus size={14} aria-hidden="true" />
						Add project folder
					</button>
					{folders.length === 0 ? (
						<span className="settings-row-meta">
							Pick a folder for local chats to work in.
						</span>
					) : null}
				</li>
			</ul>
			{adding.error ? (
				<p role="alert" className="local-error">
					{shownError(adding.error)}
				</p>
			) : null}
		</section>
	);
}

/** Local chats need Git (each chat works in its own copy of the folder). */
function GitMissingRow({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const git = gitInstallHelp(bridge?.platform ?? "linux");
	const hint = `${git.hint}${
		bridge?.platform === "win32" && state.gitBash === false
			? " Git Bash is also needed: install Git for Windows with its default options."
			: ""
	}`;
	return (
		<li
			className="settings-row local-warning-row"
			data-kind="git-missing"
			aria-label="Git not found"
		>
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<CircleAlert size={16} aria-hidden="true" />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">Git not found</span>
					<span className="settings-row-meta" title={hint}>
						{hint}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				<button
					type="button"
					className="settings-secondary"
					onClick={() => open(git.url)}
				>
					Get Git
				</button>
			</div>
		</li>
	);
}
