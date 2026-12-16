import { useServerFn } from "@tanstack/react-start";
import { RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import type { AccountCustomizations } from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	MOD_CAPABILITY_LABELS,
	type ModCapability,
} from "#/domain/mod-manifest";
import type { ModInstallPreview } from "#/domain/mods-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { saveMyCustomizationsFn } from "./customizations.fn";
import { applyCustomizations } from "./customizations-host";
import { customizationsStore, useCustomizations } from "./customizations-store";
import { EXAMPLE_MODS, type ExampleMod } from "./examples";
import { useAllMods } from "./mod-host";
import { CustomizationRow } from "./mods-settings";
import { PART_EXAMPLE_MODS } from "./part-examples";

const SLOT_WORDS: Record<string, string> = {
	"panel.tab": "a right-panel tab",
	"sidebar.section": "a sidebar section",
	"composer.action": "a message box button",
	"composer.command": "a slash command",
	"message.action": "a button on replies",
	"status.item": "a status item",
	theme: "a theme",
	"reply.block": "live blocks in replies",
	page: "a page in the sidebar",
	"command.palette": "command palette entries",
	"thread.badge": "badges on threads",
	"thread.action": "thread menu entries",
	"selection.action": "actions on selected text",
	overlay: "a floating card",
	"composer.menu": "message box menu entries",
	background: "a background behind the app",
	part: "a built-in part, drawn its own way",
};

/** The web keeps mods with the account: a change there is saved to it. */
function useAccountSave() {
	const save = useServerFn(saveMyCustomizationsFn);
	return async (
		change: (bundle: AccountCustomizations) => AccountCustomizations,
	) => {
		const current = customizationsStore.get();
		if (current.source !== "account") return;
		const account = change(current.account);
		await save({ data: account });
		const next = { ...current, account };
		customizationsStore.set(next);
		applyCustomizations(next);
	};
}

/** Every mod in the folder (or the account), with its switch, reset and remove. */
export function ModsList() {
	const current = useCustomizations();
	const all = useAllMods();
	const mods = desktopBridge()?.mods;
	const saveAccount = useAccountSave();
	const off = new Set(
		current.source === "desktop"
			? (current.snapshot.off ?? [])
			: current.source === "account"
				? (current.account.off ?? [])
				: [],
	);
	if (!all.length) return null;
	const setOn = (folder: string, on: boolean) =>
		mods?.setModOn
			? mods.setModOn(folder, on)
			: saveAccount((bundle) => ({
					...bundle,
					off: on
						? (bundle.off ?? []).filter((name) => name !== folder)
						: [...(bundle.off ?? []), folder],
				}));
	const remove = (folder: string) =>
		mods?.remove
			? mods.remove(folder)
			: saveAccount((bundle) => ({
					...bundle,
					mods: (bundle.mods ?? []).filter((mod) => mod.folder !== folder),
				}));
	return (
		<div className="settings-group" data-mods="mods">
			{all.map((mod) => (
				<CustomizationRow
					key={mod.folder}
					path={mod.folder}
					title={mod.ok ? mod.manifest.name : mod.folder}
					meta={
						mod.ok
							? mod.manifest.description || `Mod ${mod.manifest.version}`
							: (mod.problems[0] ?? "Does not load")
					}
					actions={
						<>
							{mods?.reset ? (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									aria-label={`Reset ${mod.folder}`}
									title="Reset to its first version"
									data-mods-reset={mod.folder}
									onClick={() =>
										void mods.reset?.(mod.folder).then(
											() => toast("Reset to its first version."),
											() => toast.error("Could not reset this mod."),
										)
									}
								>
									<RotateCcw size={16} strokeWidth={1.5} />
								</Button>
							) : null}
							<Button
								type="button"
								size="sm"
								variant="ghost"
								aria-label={`Remove ${mod.folder}`}
								title="Remove"
								onClick={() =>
									void remove(mod.folder).catch(() =>
										toast.error("Could not remove this mod."),
									)
								}
							>
								<Trash2 size={16} strokeWidth={1.5} />
							</Button>
							<SettingsSwitch
								aria-label={`Turn ${mod.folder} on or off`}
								data-mods-switch={mod.folder}
								checked={!off.has(mod.folder)}
								disabled={!mod.ok}
								onCheckedChange={(on) =>
									void setOn(mod.folder, on)?.catch(() =>
										toast.error("Could not change this mod."),
									)
								}
							/>
						</>
					}
				/>
			))}
		</div>
	);
}

/** "Install from a git address": what the mod can do is shown first; nothing is installed until Install. */
export function InstallFromGit() {
	const mods = desktopBridge()?.mods;
	const [address, setAddress] = useState("");
	const [preview, setPreview] = useState<ModInstallPreview | null>(null);
	const [busy, setBusy] = useState(false);
	if (!mods?.previewInstall) return null;
	const look = async () => {
		setBusy(true);
		try {
			setPreview((await mods.previewInstall?.(address.trim())) ?? null);
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Could not read that repository.",
			);
		} finally {
			setBusy(false);
		}
	};
	const install = async () => {
		if (!preview) return;
		setBusy(true);
		try {
			await mods.confirmInstall?.(preview.token);
			toast(`Installed ${preview.name}.`);
			setPreview(null);
			setAddress("");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not install.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="settings-group mods-install" data-mods="install">
			<div className="settings-row">
				<input
					className="mods-install-input"
					aria-label="Git address of a mod"
					placeholder="Install from a git address"
					value={address}
					onChange={(event) => setAddress(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && address.trim()) void look();
					}}
				/>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={!address.trim() || busy}
					onClick={() => void look()}
				>
					Look
				</Button>
			</div>
			{preview ? (
				<div className="mods-preview" data-mods="install-preview">
					<p className="settings-row-title">
						{preview.name} {preview.version}
					</p>
					{preview.description ? (
						<p className="settings-row-meta">{preview.description}</p>
					) : null}
					{preview.kind === "plugin" ? (
						<p className="mods-preview-warning">
							Full access to this computer: files, network and your accounts
							here.
						</p>
					) : (
						<ul className="mods-preview-list" data-mods="capabilities">
							{preview.capabilities.length === 0 ? (
								<li>Shows its own content only</li>
							) : null}
							{preview.capabilities.map((capability) => (
								<li key={capability} data-capability={capability}>
									{MOD_CAPABILITY_LABELS[capability as ModCapability] ??
										capability}
									{capability === "net" ? `: ${preview.net.join(", ")}` : ""}
								</li>
							))}
						</ul>
					)}
					<p className="settings-row-meta">
						Adds{" "}
						{[
							...new Set(preview.slots.map((slot) => SLOT_WORDS[slot] ?? slot)),
						].join(", ") || "nothing visible"}
						{preview.replaces ? ". Replaces the installed one." : "."}
					</p>
					<div className="mods-preview-actions">
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => {
								void mods.cancelInstall?.(preview.token);
								setPreview(null);
							}}
						>
							Cancel
						</Button>
						<Button
							type="button"
							size="sm"
							disabled={busy}
							onClick={() => void install()}
						>
							Install
						</Button>
					</div>
				</div>
			) : null}
		</div>
	);
}

function ExampleCard(props: {
	readonly example: ExampleMod;
	readonly added: boolean;
}) {
	const mods = desktopBridge()?.mods;
	const saveAccount = useAccountSave();
	const { example } = props;
	const add = () =>
		mods?.add
			? mods.add(example.id, example.files)
			: saveAccount((bundle) => ({
					...bundle,
					mods: [
						...(bundle.mods ?? []).filter((mod) => mod.folder !== example.id),
						{ folder: example.id, files: example.files },
					],
				}));
	return (
		<li className="mods-example" data-mods-example={example.id}>
			<div className="mods-example-shots">
				<img
					src={`/mods/examples/${example.id}-before.png`}
					alt={`${example.name}, before`}
					loading="lazy"
					onError={(event) => {
						event.currentTarget.hidden = true;
					}}
				/>
				<img
					src={`/mods/examples/${example.id}-after.png`}
					alt={`${example.name}, after`}
					loading="lazy"
					onError={(event) => {
						event.currentTarget.hidden = true;
					}}
				/>
			</div>
			<div className="mods-example-text">
				<span className="settings-row-title">{example.name}</span>
				<span className="settings-row-meta">{example.line}</span>
			</div>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				disabled={props.added}
				onClick={() =>
					void add().then(
						() => toast(`Added ${example.name}.`),
						() => toast.error("Could not add it."),
					)
				}
			>
				{props.added ? "Added" : "Add"}
			</Button>
		</li>
	);
}

/** Ready-made mods to add as they are, or to ask the Customize chat to change. */
export function ExampleGallery() {
	const all = useAllMods();
	const current = useCustomizations();
	if (current.source === "loading") return null;
	return (
		<div className="mods-examples" data-mods="examples">
			<h4 className="mods-subhead">Examples</h4>
			<ul className="mods-example-list">
				{[...EXAMPLE_MODS, ...PART_EXAMPLE_MODS].map((example) => (
					<ExampleCard
						key={example.id}
						example={example}
						added={all.some((mod) => mod.folder === example.id)}
					/>
				))}
			</ul>
		</div>
	);
}
