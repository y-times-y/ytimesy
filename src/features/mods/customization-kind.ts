/** A mod's kind in one plain word, from the slots it fills. */
export function kindWord(slotTypes: readonly string[]): string {
	if (slotTypes.includes("theme")) return "Theme";
	if (slotTypes.includes("background")) return "Background";
	return "Mod";
}
