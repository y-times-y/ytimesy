import { History, Undo2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { ModsHistoryEntry } from "#/domain/mods-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { applyCustomizations } from "./customizations-host";
import {
	customizationsStore,
	safeModeOf,
	setWebSafeMode,
	useCustomizations,
	webSafeMode,
} from "./customizations-store";
import { ExampleGallery, InstallFromGit, ModsList } from "./mods-gallery";
import { PartsSettings } from "./parts-settings";
import { PluginsSettings } from "./plugins-settings";
import { ThemeContrastPreview } from "./theme-contrast-preview";

/** The app's safe-mode keyboard shortcut (packages/desktop/src/mods/safe-mode.ts). */
const SAFE_MODE_SHORTCUT_LABEL =
	typeof navigator !== "undefined" && /Mac/.test(navigator.platform)
		? "Option-Shift-Command-S"
		: "Ctrl+Alt+Shift+S";

const SAFE_MODE_WHY = {
	menu: "Turned off from the Help menu.",
	flag: "Started with safe mode for this launch.",
	crashes: "Turned off after the app crashed twice.",
	settings: "Turned off here.",
	shortcut: "Turned off with the keyboard shortcut.",
} as const;

/** "3 min ago", "2 h ago", or the date. */
function when(at: number) {
	const minutes = Math.round((Date.now() - at) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
	return new Date(at).toLocaleDateString();
}

/** A request for the Customize box: a chat's Open Customize link (`?settings=mods&customize=…`). */
export type CustomizePrefill = { readonly text: string; readonly at: number };

/**
 * The prompt that opens the Customize chat (the desktop app: a local chat in
 * the mods folder). A prefilled request waits for the person to press
 * Customize.
 */
export function CustomizeBox(props: {
	readonly onCustomize: (text: string) => Promise<void>;
	readonly prefill?: CustomizePrefill;
}) {
	const [text, setText] = useState(props.prefill?.text ?? "");
	const [busy, setBusy] = useState(false);
	const prefill = props.prefill;
	useEffect(() => {
		if (prefill) setText(prefill.text);
	}, [prefill]);
	const start = async () => {
		const asked = text.trim();
		if (!asked || busy) return;
		setBusy(true);
		try {
			await props.onCustomize(asked);
			setText("");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not start the chat.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="settings-group mods-customize" data-mods="customize">
			<textarea
				className="mods-customize-input"
				aria-label="Describe what you want to change"
				placeholder="Describe what you want to change"
				value={text}
				rows={2}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						void start();
					}
				}}
			/>
			<div className="mods-customize-actions">
				<Button
					type="button"
					size="sm"
					disabled={!text.trim() || busy}
					onClick={() => void start()}
				>
					Customize
				</Button>
			</div>
		</div>
	);
}

function VersionList(props: {
	readonly path: string;
	readonly onRestored: () => void;
}) {
	const [versions, setVersions] = useState<readonly ModsHistoryEntry[] | null>(
		null,
	);
	const mods = desktopBridge()?.mods;
	useEffect(() => {
		let live = true;
		void mods?.history(props.path).then(
			(found) => live && setVersions(found),
			() => live && setVersions([]),
		);
		return () => {
			live = false;
		};
	}, [mods, props.path]);
	if (!versions) return <p className="settings-row-meta">Loading…</p>;
	return (
		<ul className="mods-versions" data-mods="versions">
			{versions.map((version, index) => (
				<li key={version.hash} className="mods-version">
					<span className="mods-version-label" title={version.hash.slice(0, 8)}>
						{version.label}
					</span>
					<span className="settings-row-meta">{when(version.at)}</span>
					{index === 0 ? (
						<span className="settings-row-meta">Current</span>
					) : (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() =>
								void mods
									?.restore(props.path, version.hash)
									.then(props.onRestored, () =>
										toast.error("Could not restore that version."),
									)
							}
						>
							Restore
						</Button>
					)}
				</li>
			))}
		</ul>
	);
}

/** One customization's row: its name, its own actions, and on the desktop its versions. */
export function CustomizationRow(props: {
	readonly path: string;
	readonly title: string;
	readonly meta: string;
	readonly actions?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const desktop = Boolean(desktopBridge()?.mods);
	return (
		<div className="settings-row-stack" data-mods-item={props.path}>
			<div className="settings-row">
				<div className="settings-row-text">
					<span className="settings-row-title">{props.title}</span>
					<span className="settings-row-meta">{props.meta}</span>
				</div>
				<div className="settings-row-actions">
					{props.actions}
					{desktop ? (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							aria-label={`Versions of ${props.title}`}
							title="Versions"
							aria-expanded={open}
							onClick={() => setOpen(!open)}
						>
							<History size={16} strokeWidth={1.5} />
						</Button>
					) : null}
				</div>
			</div>
			{open ? (
				<VersionList path={props.path} onRestored={() => setOpen(false)} />
			) : null}
		</div>
	);
}

/** Settings, Mods: make the app your own. */
export function ModsSettings(props: {
	/** Opens the Customize chat; absent where it cannot run (the web, for now). */
	readonly onCustomize?: (text: string) => Promise<void>;
	/** A request to put in the Customize box (a chat's Open Customize). */
	readonly customizePrefill?: CustomizePrefill;
}) {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	const safeMode = safeModeOf(current);
	const styles =
		current.source === "desktop"
			? current.snapshot.styles
			: current.source === "account"
				? current.account.styles
				: [];
	const setSafeMode = async (on: boolean) => {
		if (mods) {
			await mods.setSafeMode(on);
			return;
		}
		setWebSafeMode(on);
		if (current.source === "account") {
			const next = { ...current, safeMode: webSafeMode() };
			customizationsStore.set(next);
			applyCustomizations(next);
		}
	};
	const undo = async () => {
		const result = await mods?.undo().catch(() => null);
		if (!result) toast.error("Could not undo.");
		else if (result.undone) toast(`Undid "${result.undone}"`);
		else toast("Nothing to undo.");
	};
	return (
		<section className="settings-section" data-mods="settings">
			<header className="settings-section-head">
				<div>
					<h3>Mods</h3>
					<p title="Ask for a change in your own words. The agent writes it, it shows at once, and every change can be undone.">
						Make the app your own.
					</p>
				</div>
				{mods ? (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						data-mods="undo"
						onClick={() => void undo()}
					>
						<Undo2 size={16} strokeWidth={1.5} />
						Undo last change
					</Button>
				) : null}
			</header>
			{props.onCustomize ? (
				<CustomizeBox
					onCustomize={props.onCustomize}
					{...(props.customizePrefill
						? { prefill: props.customizePrefill }
						: {})}
				/>
			) : (
				<p
					className="settings-copy"
					title="Customizations you make in the desktop app follow your account here."
				>
					Customize from the desktop app.
				</p>
			)}
			<div className="settings-group">
				<div className="settings-row">
					<div className="settings-row-text">
						<label htmlFor="mods-safe-mode" className="settings-row-title">
							Safe mode
						</label>
						<span
							className="settings-row-meta"
							title={`Turns every style, mod and plugin off in one step. Nothing is deleted. Also in the Help menu, and ${SAFE_MODE_SHORTCUT_LABEL} anywhere in the app.`}
						>
							{safeMode.on && safeMode.reason
								? SAFE_MODE_WHY[safeMode.reason]
								: "Turn all customizations off."}
						</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							id="mods-safe-mode"
							data-mods="safe-mode"
							checked={current.source === "loading" ? undefined : safeMode.on}
							onCheckedChange={(on) => void setSafeMode(on)}
						/>
					</div>
				</div>
			</div>
			<div className="settings-group" data-mods="styles">
				{styles.length === 0 ? (
					<p className="settings-row-meta mods-empty">No styles yet.</p>
				) : (
					styles.map((style) => (
						<CustomizationRow
							key={style.path}
							path={style.path}
							title={style.path.replace(/^styles\//, "")}
							meta="Style"
						/>
					))
				)}
			</div>
			<ModsList />
			<ThemeContrastPreview />
			<PartsSettings />
			<PluginsSettings />
			<InstallFromGit />
			<ExampleGallery />
		</section>
	);
}
