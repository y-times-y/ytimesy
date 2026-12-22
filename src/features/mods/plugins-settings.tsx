import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { PluginView } from "#/domain/mods-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { useCustomizations } from "./customizations-store";

const STATE_LINE: Record<PluginView["state"], string> = {
	blocked: "Not allowed",
	off: "Off",
	starting: "Starting",
	running: "Running",
	stopped: "Stopped",
	failed: "Stopped after a problem",
};

/** The prompt before one plugin gets full access: it says exactly what that means. */
function TrustPrompt(props: {
	readonly plugin: PluginView;
	readonly onAnswer: (yes: boolean) => void;
}) {
	return (
		<div className="mod-question-backdrop">
			<div
				role="alertdialog"
				aria-labelledby="plugin-trust-title"
				className="mod-question"
				data-plugin-trust={props.plugin.folder}
			>
				<p id="plugin-trust-title" className="mod-question-title">
					Give {props.plugin.name} full access?
				</p>
				<p className="mod-question-text">
					It runs as you on this computer: your files, the network and your
					accounts here. Allow only code you trust.
				</p>
				<div className="mod-question-actions">
					<button
						type="button"
						className="settings-secondary"
						onClick={() => props.onAnswer(false)}
					>
						Cancel
					</button>
					<button
						type="button"
						className="settings-primary"
						onClick={() => props.onAnswer(true)}
					>
						Allow full access
					</button>
				</div>
			</div>
		</div>
	);
}

/** The one switch that lets full-access plugins run at all (desktop only). */
export function AllowPluginsRow() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	if (current.source !== "desktop" || !mods?.setAllowPlugins) return null;
	return (
		<div className="settings-row">
			<div className="settings-row-text">
				<label htmlFor="allow-plugins" className="settings-row-title">
					Allow plugins
				</label>
				<span
					className="settings-row-meta"
					title="Plugins run code on this computer with full access. Each one still asks before it runs."
				>
					Each one still asks first.
				</span>
			</div>
			<div className="settings-row-actions">
				<SettingsSwitch
					id="allow-plugins"
					data-mods="allow-plugins"
					checked={current.snapshot.allowPlugins === true}
					onCheckedChange={(on) =>
						void mods
							.setAllowPlugins?.(on)
							.catch(() => toast.error("Could not change plugins."))
					}
				/>
			</div>
		</div>
	);
}

/** "Approve plugins automatically": agent-written plugins run without a card (off by default). */
export function AutoApprovePluginsRow() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	if (current.source !== "desktop" || !mods?.setAutoApprovePlugins) return null;
	return (
		<div className="settings-row">
			<div className="settings-row-text">
				<label htmlFor="auto-approve-plugins" className="settings-row-title">
					Approve plugins automatically
				</label>
				<span
					className="settings-row-meta"
					title="Agent-written plugins run with full access to this computer, without asking."
				>
					Agent-written plugins run without asking.
				</span>
			</div>
			<div className="settings-row-actions">
				<SettingsSwitch
					id="auto-approve-plugins"
					data-mods="auto-approve-plugins"
					checked={current.snapshot.autoApprovePlugins === true}
					onCheckedChange={(on) =>
						void mods
							.setAutoApprovePlugins?.(on)
							.catch(() => toast.error("Could not change plugins."))
					}
				/>
			</div>
		</div>
	);
}

/** The plugins as rows of the customizations list: Allow or Revoke, and the prompt before full access. */
export function PluginRows() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	const [asking, setAsking] = useState<PluginView | null>(null);
	if (current.source !== "desktop" || !mods?.setAllowPlugins) return null;
	const plugins = current.snapshot.plugins ?? [];
	const allowed = current.snapshot.allowPlugins === true;
	const failed = () => toast.error("Could not change plugins.");
	return (
		<>
			{plugins.map((plugin) => (
				<div
					className="settings-row"
					key={plugin.folder}
					data-plugin={plugin.folder}
					data-plugin-state={plugin.state}
				>
					<div className="settings-row-text">
						<span className="settings-row-title">{plugin.name}</span>
						<span
							className="settings-row-meta"
							title={plugin.message ?? plugin.description}
						>
							Plugin · {STATE_LINE[plugin.state]}
						</span>
					</div>
					<div className="settings-row-actions">
						{plugin.trusted ? (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								onClick={() =>
									void mods.trustPlugin?.(plugin.folder, false).catch(failed)
								}
							>
								Revoke
							</Button>
						) : (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								disabled={!allowed}
								title={allowed ? undefined : "Allow plugins first"}
								onClick={() => setAsking(plugin)}
							>
								Allow
							</Button>
						)}
					</div>
				</div>
			))}
			{asking ? (
				<TrustPrompt
					plugin={asking}
					onAnswer={(yes) => {
						const plugin = asking;
						setAsking(null);
						if (yes) void mods.trustPlugin?.(plugin.folder, true).catch(failed);
					}}
				/>
			) : null}
		</>
	);
}
