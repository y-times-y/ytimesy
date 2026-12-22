import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";
import { SettingsSwitch } from "../workspace/settings-switch";
import { kindWord } from "./customization-kind";
import { useAllMods } from "./mod-host";
import { CustomizationRow } from "./mods-settings";
import { useLowContrast } from "./use-low-contrast";
import { useModChanges } from "./use-mod-changes";

/** Every mod in the folder (or the account): a switch, and Versions, Reset and Remove behind one menu. */
export function ModsList() {
	const all = useAllMods();
	const lowContrast = useLowContrast();
	const mods = desktopBridge()?.mods;
	const { off, setOn, saveAccount } = useModChanges();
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
