import { shownError } from "#/lib/shown-error";
import "./local-devices.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, CircleCheck, Laptop } from "lucide-react";
import { useState } from "react";
import { claudeCodeVersionNote } from "#/domain/claude-code-version";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { unlessStalePairing } from "#/domain/local-capabilities";
import { useLocalFirstActive } from "#/domain/local-first-active";
import {
	CLAUDE_CODE_INSTALL_URL,
	gitInstallHelp,
} from "#/domain/local-requirements";
import { LocalComputerSetup } from "./local-computer-setup";
import {
	localDevicesFn,
	removeLocalDeviceFn,
	setRemoteStartsFn,
} from "./local-devices.fn";
import { DEVICES_KEY, useUnpairWhenUnknown } from "./use-computers";
import { useLocalChats } from "./use-local-chats";

/**
 * Settings › This computer (docs/local-execution.md): pair the desktop app
 * so chats can run here, with the keys and folders kept on this computer.
 */
export function LocalDevicesSettings() {
	const bridge = desktopBridge();
	const localFirst = useLocalFirstActive();
	const local = useLocalChats();
	const listDevices = useServerFn(localDevicesFn);
	const devices = useQuery({
		queryKey: DEVICES_KEY,
		queryFn: () => listDevices(),
	});
	// "Ready" must not outlive the server's record of this computer.
	useUnpairWhenUnknown(local, devices.data);
	const shown = unlessStalePairing(local, devices.data);
	const unavailable = !bridge?.local ? (
		<p className="settings-copy">
			Open ytimesy in the desktop app to run chats on this computer.
		</p>
	) : devices.data && !devices.data.enabled ? (
		<p className="settings-copy">
			Local chats are not available for your account yet.
		</p>
	) : shown ? null : (
		<p className="settings-copy">Loading…</p>
	);
	return (
		<>
			{unavailable ? (
				<section className="settings-section">
					<header className="settings-section-head">
						<div>
							<h3>This computer</h3>
							<p title="The model is reached from this computer with your own key, in a folder you pick.">
								Run chats on your computer, in your own folders.
							</p>
						</div>
					</header>
					{unavailable}
				</section>
			) : shown ? (
				<LocalComputerSetup
					state={shown}
					device={devices.data?.devices.find(
						(device) => device.id === shown.deviceId,
					)}
					{...(devices.data?.enabled
						? {
								// New chats are content-free only when the app and the server both have local-first on.
								contentHome:
									devices.data.localFirst && localFirst
										? ("device" as const)
										: ("account" as const),
							}
						: {})}
				/>
			) : null}
			{devices.data?.enabled && devices.data.devices.length > 0 ? (
				<PairedComputers
					devices={devices.data.devices}
					thisDeviceId={local?.deviceId ?? null}
				/>
			) : null}
		</>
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
		readonly remoteStarts?: boolean;
	}[];
	thisDeviceId: string | null;
}) {
	const queryClient = useQueryClient();
	const remove = useServerFn(removeLocalDeviceFn);
	const setRemoteStarts = useServerFn(setRemoteStartsFn);
	// Turning it off works from anywhere; turning it on only in the app on that computer.
	const turningOff = useMutation({
		mutationFn: (deviceId: string) =>
			setRemoteStarts({ data: { deviceId, allowed: false } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
	});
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
									{" · "}
									<span
										title={
											device.remoteStarts
												? "Your other devices can start chats here. They can run code on this computer."
												: "Only the app on this computer starts new chats here. Your devices can still message chats already here. Turn it on in ytimesy on that computer."
										}
									>
										{device.remoteStarts
											? "Remote starts on"
											: "Remote starts off"}
									</span>
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							{device.remoteStarts ? (
								<button
									type="button"
									className="settings-secondary"
									disabled={turningOff.isPending}
									title="Stops your other devices from starting chats on this computer."
									onClick={() => turningOff.mutate(device.id)}
								>
									Turn off remote starts
								</button>
							) : null}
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
			{removing.error ? <p role="alert">{shownError(removing.error)}</p> : null}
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
					// One plain line when it is older or newer than the version ytimesy is tested with.
					meta:
						claudeCodeVersionNote(state.claudeCode) ??
						"Local chats can use your Claude plan.",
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
