import { Ellipsis, Undo2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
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
import { Looks } from "./looks";
import { useAllMods } from "./mod-host";
import { ModIdeas } from "./mod-ideas";
import { ModsList } from "./mods-list";
import { PartsSettings } from "./parts-settings";
import {
	AllowPluginsRow,
	AutoApprovePluginsRow,
	PluginRows,
} from "./plugins-settings";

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

/** One customization's row: its name and kind, a switch, and Versions, Reset and Remove behind one menu. */
export function CustomizationRow(props: {
	readonly path: string;
	readonly title: string;
	readonly meta: ReactNode;
	readonly actions?: ReactNode;
	readonly onReset?: () => void;
	readonly onRemove?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [menu, setMenu] = useState(false);
	const desktop = Boolean(desktopBridge()?.mods);
	const hasMenu = desktop || props.onRemove;
	const pick = (act: () => void) => () => {
		setMenu(false);
		act();
	};
	return (
		<div className="settings-row-stack" data-mods-item={props.path}>
			<div className="settings-row">
				<div className="settings-row-text">
					<span className="settings-row-title">{props.title}</span>
					<span className="settings-row-meta">{props.meta}</span>
				</div>
				<div className="settings-row-actions">
					{props.actions}
					{hasMenu ? (
						<Popover open={menu} onOpenChange={setMenu}>
							<PopoverTrigger asChild>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									aria-label={`More for ${props.title}`}
									title="More"
								>
									<Ellipsis size={16} strokeWidth={1.5} />
								</Button>
							</PopoverTrigger>
							<PopoverContent align="end" className="mods-menu w-40 gap-0 p-1">
								{desktop ? (
									<button
										type="button"
										className="mods-menu-item"
										onClick={pick(() => setOpen(!open))}
									>
										Versions
									</button>
								) : null}
								{props.onReset ? (
									<button
										type="button"
										className="mods-menu-item"
										data-mods-reset={props.path}
										onClick={pick(props.onReset)}
									>
										Reset
									</button>
								) : null}
								{props.onRemove ? (
									<button
										type="button"
										className="mods-menu-item"
										data-mods-remove={props.path}
										onClick={pick(props.onRemove)}
									>
										Remove
									</button>
								) : null}
							</PopoverContent>
						</Popover>
					) : null}
				</div>
			</div>
			{open ? (
				<VersionList path={props.path} onRestored={() => setOpen(false)} />
			) : null}
		</div>
	);
}

function AllowPluginsGroup() {
	const current = useCustomizations();
	if (current.source !== "desktop" || !desktopBridge()?.mods?.setAllowPlugins)
		return null;
	return (
		<div className="settings-group" data-mods="plugins">
			<AllowPluginsRow />
			<AutoApprovePluginsRow />
		</div>
	);
}

/** Settings, Mods: make the app your own. */
export function ModsSettings() {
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
	const plugins =
		current.source === "desktop" ? (current.snapshot.plugins ?? []) : [];
	const empty = useAllMods().length + styles.length + plugins.length === 0;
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
						className="mods-undo"
						data-mods="undo"
						onClick={() => void undo()}
					>
						<Undo2 size={16} strokeWidth={1.5} />
						Undo last change
					</Button>
				) : null}
			</header>
			{mods ? null : (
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
			{/* Empty in the desktop app: the ideas below say what to do. */}
			{empty && mods ? null : (
				<div className="settings-group" data-mods="mods">
					{styles.map((style) => (
						<CustomizationRow
							key={style.path}
							path={style.path}
							title={style.path.replace(/^styles\//, "")}
							meta="Style"
						/>
					))}
					<ModsList />
					<PluginRows />
					{empty ? (
						<p className="settings-row-meta mods-empty">Nothing yet.</p>
					) : null}
				</div>
			)}
			<Looks />
			<ModIdeas />
			<AllowPluginsGroup />
			<PartsSettings />
		</section>
	);
}
