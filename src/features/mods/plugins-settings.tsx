import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { PluginView } from "#/domain/mods-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { useCustomizations } from "./customizations-store";
import { PLUGIN_EXAMPLES } from "./plugin-examples";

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
					It runs as you on this computer: it can read and change your files,
					reach the network, and use the accounts you are signed in to here.
					Allow only code you trust.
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

/** Settings, Mods (desktop): full-access plugins, off until the person allows them. */
export function PluginsSettings() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	const [asking, setAsking] = useState<PluginView | null>(null);
	if (current.source !== "desktop" || !mods?.setAllowPlugins) return null;
	const plugins = current.snapshot.plugins ?? [];
	const allowed = current.snapshot.allowPlugins === true;
	const failed = () => toast.error("Could not change plugins.");
	return (
		<div className="mods-plugins" data-mods="plugins">
			<h4 className="mods-subhead">Full-access plugins</h4>
			<div className="settings-group">
				<div className="settings-row">
					<div className="settings-row-text">
						<label htmlFor="allow-plugins" className="settings-row-title">
							Allow full-access plugins
						</label>
						<span
							className="settings-row-meta"
							title="Plugins run Node code on this computer, each in its own process, and can add tools for your chats here. Each one also asks before it runs."
						>
							Desktop only. Each plugin still asks first.
						</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							id="allow-plugins"
							data-mods="allow-plugins"
							checked={allowed}
							onCheckedChange={(on) =>
								void mods.setAllowPlugins?.(on).catch(failed)
							}
						/>
					</div>
				</div>
				{plugins.map((plugin) => (
					<div
						className="settings-row"
						key={plugin.folder}
						data-plugin={plugin.folder}
						data-plugin-state={plugin.state}
					>
						<div className="settings-row-text">
							<span className="settings-row-title">
								{plugin.name} {plugin.version}
							</span>
							<span
								className="settings-row-meta"
								title={plugin.message ?? plugin.description}
							>
								{STATE_LINE[plugin.state]}
								{plugin.tools.length ? ` · ${plugin.tools.join(", ")}` : ""}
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
									title={
										allowed ? undefined : "Allow full-access plugins first"
									}
									onClick={() => setAsking(plugin)}
								>
									Allow
								</Button>
							)}
						</div>
					</div>
				))}
			</div>
			<ul className="mods-plugin-examples" data-mods="plugin-examples">
				{PLUGIN_EXAMPLES.map((example) => {
					const added = plugins.some((plugin) => plugin.folder === example.id);
					return (
						<li
							key={example.id}
							className="settings-row"
							data-plugin-example={example.id}
						>
							<div className="settings-row-text">
								<span className="settings-row-title">{example.name}</span>
								<span className="settings-row-meta">{example.line}</span>
							</div>
							<div className="settings-row-actions">
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={added}
									onClick={() =>
										void mods
											.add?.(example.id, example.files)
											.then(
												() => toast(`Added ${example.name}. Allow it to run.`),
												failed,
											)
									}
								>
									{added ? "Added" : "Add"}
								</Button>
							</div>
						</li>
					);
				})}
			</ul>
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
		</div>
	);
}
