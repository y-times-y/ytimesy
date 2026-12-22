import { useServerFn } from "@tanstack/react-start";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { AccountCustomizations } from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { kindWord } from "./customization-kind";
import { saveMyCustomizationsFn } from "./customizations.fn";
import { applyCustomizations } from "./customizations-host";
import { customizationsStore, useCustomizations } from "./customizations-store";
import { useAllMods } from "./mod-host";
import { CustomizationRow } from "./mods-settings";
import { useLowContrast } from "./use-low-contrast";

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

/** Every mod in the folder (or the account): a switch, and Versions, Reset and Remove behind one menu. */
export function ModsList() {
	const current = useCustomizations();
	const all = useAllMods();
	const lowContrast = useLowContrast();
	const mods = desktopBridge()?.mods;
	const saveAccount = useAccountSave();
	const off = new Set(
		current.source === "desktop"
			? (current.snapshot.off ?? [])
			: current.source === "account"
				? (current.account.off ?? [])
				: [],
	);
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
		<>
			{all.map((mod) => {
				const themed =
					mod.ok &&
					!off.has(mod.folder) &&
					mod.manifest.slots.some((slot) => slot.type === "theme");
				return (
					<CustomizationRow
						key={mod.folder}
						path={mod.folder}
						title={mod.ok ? mod.manifest.name : mod.folder}
						meta={
							mod.ok ? (
								<>
									{kindWord(mod.manifest.slots.map((slot) => slot.type))}
									{themed && lowContrast.length ? (
										<span
											className="mods-contrast-low"
											data-mods="contrast"
											data-low={lowContrast.map((row) => row.id).join(" ")}
											title={lowContrast
												.map((row) => `${row.label} ${row.ratio.toFixed(1)}:1`)
												.join(", ")}
										>
											<TriangleAlert
												size={13}
												strokeWidth={1.5}
												aria-hidden="true"
											/>
											Low contrast
										</span>
									) : null}
								</>
							) : (
								(mod.problems[0] ?? "Does not load")
							)
						}
						onReset={
							mods?.reset
								? () =>
										void mods.reset?.(mod.folder).then(
											() => toast("Reset to its first version."),
											() => toast.error("Could not reset this mod."),
										)
								: undefined
						}
						onRemove={() =>
							void remove(mod.folder).catch(() =>
								toast.error("Could not remove this mod."),
							)
						}
						actions={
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
						}
					/>
				);
			})}
		</>
	);
}
