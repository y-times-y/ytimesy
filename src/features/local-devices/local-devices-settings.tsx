import "./local-devices.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	Bot,
	CircleAlert,
	CircleCheck,
	Folder,
	KeyRound,
	Laptop,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { unlessStalePairing } from "#/domain/local-capabilities";
import {
	CLAUDE_CODE_INSTALL_URL,
	gitInstallHelp,
} from "#/domain/local-requirements";
import {
	isLocalSignInProvider,
	LOCAL_PROVIDERS,
	type LocalProvider,
} from "#/domain/local-route";
import { FoundLoginRows } from "./found-login-rows";
import {
	localDevicesFn,
	pairLocalDeviceFn,
	removeLocalDeviceFn,
	renewLocalDeviceFn,
} from "./local-devices.fn";
import { DEVICES_KEY, useUnpairWhenUnknown } from "./use-computers";
import { useLocalChats } from "./use-local-chats";

/** Renew the computer's identity when less than this is left of it. */
const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

const PROVIDER_LABEL: Record<LocalProvider, string> = {
	anthropic: "Anthropic",
	openai: "OpenAI",
	google: "Google",
	openrouter: "OpenRouter",
	xai: "Grok (xAI key)",
	codex: "ChatGPT plan (Codex)",
	"claude-code": "Claude Code (your Claude plan)",
};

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

/**
 * Settings › This computer (docs/local-execution.md): pair the desktop app
 * so chats can run here, with the keys and folders kept on this computer.
 */
export function LocalDevicesSettings() {
	const bridge = desktopBridge();
	const local = useLocalChats();
	const listDevices = useServerFn(localDevicesFn);
	const devices = useQuery({
		queryKey: DEVICES_KEY,
		queryFn: () => listDevices(),
	});
	// "Ready" must not outlive the server's record of this computer.
	useUnpairWhenUnknown(local, devices.data);
	const shown = unlessStalePairing(local, devices.data);
	return (
		<section className="settings-section">
			<header className="settings-section-head">
				<div>
					<h3>This computer</h3>
					<p title="The model is reached from this computer with your own key, in a folder you pick. Your chats and history stay in your account.">
						Run chats on your computer, in your own folders.
					</p>
				</div>
			</header>
			{!bridge?.local ? (
				<p className="settings-copy">
					Open ytimesy in the desktop app to run chats on this computer.
				</p>
			) : devices.data && !devices.data.enabled ? (
				<p className="settings-copy">
					Local chats are not available for your account yet.
				</p>
			) : shown ? (
				<ThisComputer state={shown} />
			) : (
				<p className="settings-copy">Loading…</p>
			)}
			{devices.data?.enabled && devices.data.devices.length > 0 ? (
				<PairedComputers
					devices={devices.data.devices}
					thisDeviceId={local?.deviceId ?? null}
				/>
			) : null}
		</section>
	);
}

function ThisComputer({ state }: { state: LocalChatsState }) {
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

	const ready =
		state.paired && state.providers.length > 0 && state.folders.length > 0;
	return (
		<div className="local-setup">
			{state.git === null ? <GitMissing state={state} /> : null}
			{state.paired ? (
				<div className="settings-group">
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<Laptop size={16} />
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">
									{state.runner === "running"
										? state.running > 0
											? `Running ${state.running} chat${state.running === 1 ? "" : "s"}`
											: "Ready for local chats"
										: state.runner === "refused"
											? "Paused"
											: "Off"}
								</span>
								<span className="settings-row-meta">
									{state.message ??
										(ready
											? "Pick this computer in a new chat."
											: "Add a model and a folder below.")}
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								disabled={unpairing.isPending}
								onClick={() => unpairing.mutate()}
							>
								Turn off
							</button>
						</div>
					</div>
				</div>
			) : (
				<form
					className="settings-group local-pair"
					onSubmit={(event) => {
						event.preventDefault();
						pairing.mutate();
					}}
				>
					<div className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<Laptop size={16} />
							</span>
							<div className="settings-row-text">
								<label
									className="settings-row-title"
									htmlFor="local-computer-name"
								>
									Run chats here
								</label>
								<span className="settings-row-meta">Name this computer</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<input
								id="local-computer-name"
								className="settings-input"
								value={name}
								maxLength={120}
								onChange={(event) => setName(event.target.value)}
							/>
							<button
								type="submit"
								className="settings-primary"
								disabled={pairing.isPending}
							>
								{pairing.isPending ? "Turning on…" : "Turn on"}
							</button>
						</div>
					</div>
					{pairing.error ? (
						<p role="alert" className="settings-row-note">
							{pairing.error.message}
						</p>
					) : state.message ? (
						<p role="status" className="settings-row-note">
							{state.message}
						</p>
					) : null}
				</form>
			)}
			<div className="local-steps" data-off={state.paired ? undefined : ""}>
				<h4 className="settings-subhead">Models</h4>
				<ul className="settings-group">
					<ClaudeCodeRow state={state} />
					<FoundLoginRows state={state} />
					<CodexSignInRow
						signedIn={state.providers.includes("codex")}
						signIn={state.codexSignIn}
					/>
					{/* Grok first among the keys: the plans and Grok are what most people look for. */}
					{LOCAL_PROVIDERS.filter(
						(provider) => !isLocalSignInProvider(provider),
					)
						.sort((a, b) => Number(b === "xai") - Number(a === "xai"))
						.map((provider) => (
							<ProviderKeyRow
								key={provider}
								provider={provider}
								saved={state.providers.includes(provider)}
							/>
						))}
				</ul>
				{state.keychain === "none" ? (
					<p className="settings-copy" role="note">
						This computer has no system keyring, so keys are saved obfuscated,
						not encrypted. Install GNOME Keyring or KWallet, then restart
						ytimesy, to protect them.
					</p>
				) : null}
				<h4 className="settings-subhead">Projects</h4>
				<FolderRows folders={state.folders} />
				{ready ? (
					<div className="local-start">
						<button
							type="button"
							className="settings-primary"
							onClick={() => window.location.assign("/")}
						>
							Start a chat on this computer
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
}

/** Claude Code on this computer: a model that uses the person's Claude plan. */
function ClaudeCodeRow({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const [checking, setChecking] = useState(false);
	const found = Boolean(state.claudeCode);
	const recheck = bridge?.local?.checkClaudeCode;
	return (
		<li className="settings-row" data-kind="claude-code">
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<Bot size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">Claude Code</span>
					<span className="settings-row-meta">
						{found
							? `Found ${state.claudeCode?.replace(/\s*\(Claude Code\)\s*$/, "")}. Uses your Claude plan.`
							: "Not found. Install it to use your Claude plan."}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{found ? null : (
					<button
						type="button"
						className="settings-secondary"
						onClick={() =>
							window.open(
								CLAUDE_CODE_INSTALL_URL,
								"_blank",
								"noopener,noreferrer",
							)
						}
					>
						How to install
					</button>
				)}
				{recheck ? (
					<button
						type="button"
						className="settings-secondary"
						disabled={checking}
						onClick={() => {
							setChecking(true);
							void recheck().finally(() => setChecking(false));
						}}
					>
						{checking ? "Checking…" : found ? "Check again" : "Check"}
					</button>
				) : null}
			</div>
		</li>
	);
}

/** Local chats need Git (each chat works in its own copy of the folder). */
function GitMissing({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const git = gitInstallHelp(bridge?.platform ?? "linux");
	return (
		<ul className="settings-group local-requirements">
			<li className="settings-row" data-ok="false">
				<div className="settings-row-main">
					<span className="settings-row-icon">
						<CircleAlert size={16} />
					</span>
					<div className="settings-row-text">
						<span className="settings-row-title">Git not found</span>
						<span className="settings-row-meta">{git.hint}</span>
					</div>
				</div>
				<div className="settings-row-actions">
					<button
						type="button"
						className="settings-secondary"
						onClick={() =>
							window.open(git.url, "_blank", "noopener,noreferrer")
						}
					>
						Get Git
					</button>
				</div>
			</li>
			{bridge?.platform === "win32" && state.gitBash === false ? (
				<li className="settings-row" data-ok="false">
					<div className="settings-row-main">
						<span className="settings-row-icon">
							<CircleAlert size={16} />
						</span>
						<div className="settings-row-text">
							<span className="settings-row-title">Git Bash not found</span>
							<span className="settings-row-meta">
								Install Git for Windows with its default options.
							</span>
						</div>
					</div>
				</li>
			) : null}
		</ul>
	);
}

/**
 * The user's ChatGPT plan on this computer (Codex): the app signs in with
 * ChatGPT's device code; the login stays in this computer's keychain.
 */
function CodexSignInRow({
	signedIn,
	signIn,
}: {
	signedIn: boolean;
	signIn: LocalChatsState["codexSignIn"];
}) {
	const starting = useMutation({
		mutationFn: async () => {
			await desktopBridge()?.local?.codexSignIn?.();
		},
	});
	const leaving = useMutation({
		mutationFn: async () => {
			await desktopBridge()?.local?.codexSignOut?.();
		},
	});
	const available = Boolean(desktopBridge()?.local?.codexSignIn);
	return (
		<li className="settings-row" data-kind="codex-sign-in">
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<KeyRound size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{PROVIDER_LABEL.codex}</span>
					<span className="settings-row-meta">
						{signedIn
							? "Signed in on this computer"
							: signIn?.status === "pending"
								? "Waiting for you to approve the code"
								: available
									? "Use your ChatGPT plan for local chats"
									: "Update the desktop app to sign in"}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{signedIn ? (
					<button
						type="button"
						className="settings-danger"
						disabled={leaving.isPending}
						onClick={() => leaving.mutate()}
					>
						Sign out
					</button>
				) : signIn?.status === "pending" ? null : (
					<button
						type="button"
						className="settings-secondary"
						disabled={!available || starting.isPending}
						onClick={() => starting.mutate()}
					>
						Sign in with ChatGPT
					</button>
				)}
			</div>
			{signIn?.status === "pending" && !signedIn ? (
				<p className="settings-row-note">
					Enter <strong data-kind="codex-code">{signIn.userCode}</strong> at{" "}
					<a href={signIn.verificationUrl} target="_blank" rel="noreferrer">
						{signIn.verificationUrl.replace(/^https:\/\//, "")}
					</a>
					. This page updates when you approve it.
				</p>
			) : null}
			{signIn?.status === "failed" && !signedIn ? (
				<p role="alert">{signIn.message}</p>
			) : null}
			{starting.error ? <p role="alert">{starting.error.message}</p> : null}
		</li>
	);
}

function ProviderKeyRow({
	provider,
	saved,
}: {
	provider: LocalProvider;
	saved: boolean;
}) {
	const [key, setKey] = useState("");
	const [editing, setEditing] = useState(false);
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
					<KeyRound size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{PROVIDER_LABEL[provider]}</span>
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
							aria-label={`${PROVIDER_LABEL[provider]} API key`}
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
						<button
							type="button"
							className="settings-secondary"
							onClick={() => setEditing(false)}
						>
							Cancel
						</button>
					</form>
				) : (
					<>
						<button
							type="button"
							className="settings-secondary"
							onClick={() => setEditing(true)}
						>
							{saved ? "Replace" : "Add key"}
						</button>
						{saved ? (
							<button
								type="button"
								className="settings-danger"
								disabled={saving.isPending}
								onClick={() => saving.mutate(null)}
							>
								Remove
							</button>
						) : null}
					</>
				)}
			</div>
			{saving.error ? <p role="alert">{saving.error.message}</p> : null}
		</li>
	);
}

function FolderRows({ folders }: { folders: readonly string[] }) {
	const adding = useMutation({
		mutationFn: async () => {
			await desktopBridge()?.local?.addFolder();
		},
	});
	return (
		<ul className="settings-group">
			{folders.map((folder) => (
				<li key={folder} className="settings-row">
					<div className="settings-row-main">
						<span className="settings-row-icon">
							<Folder size={16} />
						</span>
						<div className="settings-row-text">
							<span className="settings-row-title" title={folder}>
								{folder}
							</span>
						</div>
					</div>
					<div className="settings-row-actions">
						<button
							type="button"
							className="settings-secondary"
							onClick={() => void desktopBridge()?.local?.removeFolder(folder)}
						>
							Remove
						</button>
					</div>
				</li>
			))}
			<li className="settings-row">
				<div className="settings-row-main">
					<span className="settings-row-text settings-row-meta">
						{folders.length === 0
							? "Local chats work only in folders you add here."
							: "Each chat works in its own git worktree beside the folder."}
					</span>
				</div>
				<div className="settings-row-actions">
					<button
						type="button"
						className="settings-secondary"
						disabled={adding.isPending}
						onClick={() => adding.mutate()}
					>
						Add project folder…
					</button>
				</div>
			</li>
		</ul>
	);
}

function PairedComputers({
	devices,
	thisDeviceId,
}: {
	devices: readonly {
		readonly id: string;
		readonly name: string;
		readonly platform: string | null;
		readonly online: boolean;
	}[];
	thisDeviceId: string | null;
}) {
	const queryClient = useQueryClient();
	const remove = useServerFn(removeLocalDeviceFn);
	const removing = useMutation({
		mutationFn: async (deviceId: string) => {
			await remove({ data: { deviceId } });
			if (deviceId === thisDeviceId) await desktopBridge()?.local?.unpair();
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
	return (
		<>
			<h4 className="settings-subhead">Your computers</h4>
			<ul className="settings-group">
				{devices.map((device) => (
					<li key={device.id} className="settings-row">
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<Laptop size={16} />
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">
									{device.name}
									{device.id === thisDeviceId ? " (this computer)" : ""}
								</span>
								<span className="settings-row-meta">
									{device.online ? "Online" : "Offline"}
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-danger"
								disabled={removing.isPending}
								onClick={() => removing.mutate(device.id)}
							>
								Remove
							</button>
						</div>
					</li>
				))}
			</ul>
			{removing.error ? <p role="alert">{removing.error.message}</p> : null}
		</>
	);
}

/**
 * What local chats need on this computer (Git; Git Bash on Windows; Claude
 * Code for a Claude plan), found or not, with where to get what is missing.
 * Older apps do not report Git: then nothing is shown.
 */
export function ComputerRequirements({ state }: { state: LocalChatsState }) {
	const bridge = desktopBridge();
	const [checking, setChecking] = useState(false);
	if (state.git === undefined) return null;
	const platform = bridge?.platform ?? "linux";
	const git = gitInstallHelp(platform);
	const checkAgain = bridge?.local?.checkClaudeCode
		? () => {
				setChecking(true);
				void bridge.local
					?.checkClaudeCode?.()
					.finally(() => setChecking(false));
			}
		: null;
	const rows: {
		key: string;
		ok: boolean;
		title: string;
		meta: string;
		link?: { href: string; label: string };
	}[] = [
		state.git
			? {
					key: "git",
					ok: true,
					title: `Git ${state.git}`,
					meta: "Each local chat works in its own copy of your folder.",
				}
			: {
					key: "git",
					ok: false,
					title: "Git not found",
					meta: git.hint,
					link: { href: git.url, label: "Get Git" },
				},
		...(platform === "win32" && state.git && state.gitBash === false
			? [
					{
						key: "git-bash",
						ok: false,
						title: "Git Bash not found",
						meta: "Install Git for Windows with its default options (it includes Git Bash), then check again.",
						link: {
							href: gitInstallHelp("win32").url,
							label: "Get Git for Windows",
						},
					},
				]
			: []),
		state.claudeCode
			? {
					key: "claude-code",
					ok: true,
					title: `Claude Code ${state.claudeCode.replace(/\s*\(Claude Code\)\s*$/, "")}`,
					meta: "Local chats can use your Claude plan.",
				}
			: {
					key: "claude-code",
					ok: false,
					title: "Claude Code not found",
					meta: "Optional: install it to run local chats with your Claude plan. Model keys and the ChatGPT plan work without it.",
					link: { href: CLAUDE_CODE_INSTALL_URL, label: "How to install" },
				},
	];
	return (
		<>
			<h4 className="settings-subhead">What this computer needs</h4>
			<ul className="settings-group local-requirements">
				{rows.map((row) => (
					<li key={row.key} className="settings-row" data-ok={row.ok}>
						<div className="settings-row-main">
							<span className="settings-row-icon">
								{row.ok ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">{row.title}</span>
								<span className="settings-row-meta">{row.meta}</span>
							</div>
						</div>
						{row.ok ? null : (
							<div className="settings-row-actions">
								{row.link ? (
									<button
										type="button"
										className="settings-secondary"
										// The desktop app opens it in the person's browser.
										onClick={() =>
											window.open(
												row.link?.href,
												"_blank",
												"noopener,noreferrer",
											)
										}
									>
										{row.link.label}
									</button>
								) : null}
								{checkAgain ? (
									<button
										type="button"
										className="settings-secondary"
										disabled={checking}
										onClick={checkAgain}
									>
										{checking ? "Checking…" : "Check again"}
									</button>
								) : null}
							</div>
						)}
					</li>
				))}
			</ul>
		</>
	);
}
