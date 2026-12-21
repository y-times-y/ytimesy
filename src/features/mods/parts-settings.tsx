import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { MenuSelect } from "#/components/ui/menu-select";
import {
	choosePartDrawers,
	PART_BUILTIN,
	type PartChoices,
	partKeysOf,
	partLabel,
} from "#/domain/mod-parts";
import { useCustomizationOn } from "./customization-flag";
import { customizationsStore } from "./customizations-store";
import { useModSlots } from "./mod-host";
import { useStoppedParts } from "./mod-parts";
import { partChoices, usePartChoices } from "./part-choices";
import { saveMyPartChoicesFn } from "./part-choices.fn";

/** "Part (Mod)", or the name once when both are the same. */
export function partOptionLabel(part: string, mod: string) {
	return part === mod ? part : `${part} (${mod})`;
}

/**
 * Settings, Mods: which mod draws each part a mod can replace, or the
 * built-in one. The pick is kept with the account, so every device follows.
 */
export function PartsSettings() {
	const on = useCustomizationOn();
	const { parts } = useModSlots();
	const choices = usePartChoices();
	const stopped = useStoppedParts();
	const save = useServerFn(saveMyPartChoicesFn);
	if (!on || !parts.length) return null;
	const drawers = choosePartDrawers(parts, choices);
	const keys = [
		...new Set(parts.flatMap((placed) => partKeysOf(placed.slot))),
	].sort();
	const pick = async (key: string, value: string) => {
		const before = partChoices.get();
		const next: PartChoices = { ...before, [key]: value };
		partChoices.set(next);
		const current = customizationsStore.get();
		if (current.source === "account")
			customizationsStore.set({
				...current,
				account: { ...current.account, parts: next },
			});
		try {
			await save({ data: next });
		} catch {
			partChoices.set(before);
			toast.error("Could not save that choice.");
		}
	};
	return (
		<div className="settings-group" data-mods="parts">
			{keys.map((key) => {
				const offers = parts.filter((placed) =>
					partKeysOf(placed.slot).includes(key),
				);
				const drawer = drawers.get(key);
				const value = drawer?.key ?? PART_BUILTIN;
				const fellBack = drawer ? stopped.has(drawer.key) : false;
				return (
					<div className="settings-row" key={key} data-mods-part={key}>
						<div className="settings-row-text">
							<span className="settings-row-title">{partLabel(key)}</span>
							<span
								className="settings-row-meta"
								title={
									fellBack
										? "It stopped on this page. The built-in one shows until it loads again."
										: undefined
								}
							>
								{fellBack
									? "Stopped, showing built-in"
									: drawer?.slot.mode === "decorate"
										? "Adds to the built-in one"
										: drawer
											? "Drawn by a mod"
											: "Built-in"}
							</span>
						</div>
						<div className="settings-row-actions">
							<MenuSelect
								aria-label={`Who draws the ${partLabel(key).toLowerCase()}`}
								align="end"
								value={value}
								onValueChange={(next) => void pick(key, next)}
								options={[
									{ value: PART_BUILTIN, label: "Built-in" },
									...offers.map((placed) => ({
										value: placed.key,
										label: partOptionLabel(
											placed.slot.title,
											placed.mod.manifest.name,
										),
									})),
								]}
							/>
						</div>
					</div>
				);
			})}
		</div>
	);
}
