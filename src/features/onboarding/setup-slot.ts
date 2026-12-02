/**
 * The setup card appears after its answers arrive (the account, GitHub, the
 * model, this browser's choices), and the new chat centers its content, so a
 * card that arrives late moves the composer. The card's place is therefore
 * held from the first paint: a hidden stand-in with the card's own height.
 * What this device saw last time says which stand-in (the full card, the
 * folded line, or none for an account that finished setup), and the inline
 * script below applies it before the first paint. No saved answer holds the
 * full card, as a new account needs it.
 */
export type SetupSlot = "card" | "bar" | "none";

export const SETUP_SLOT_KEY = "ytimesy.setup.slot";

export function parseSetupSlot(raw: string | null): SetupSlot {
	return raw === "bar" || raw === "none" ? raw : "card";
}

export function writeSetupSlot(slot: SetupSlot) {
	try {
		window.localStorage.setItem(SETUP_SLOT_KEY, slot);
	} catch {
		// No storage: the next load holds the full card again.
	}
}

/**
 * Self-contained, inlined right after the slot's server HTML: marks the
 * slot with this device's saved choice (data-slot) before the first paint.
 * styles in setup-checklist.css show the matching stand-in.
 */
export function showSetupSlot(key: string) {
	const slot = document.currentScript?.previousElementSibling;
	if (!(slot instanceof HTMLElement)) return;
	let saved: string | null = null;
	try {
		saved = window.localStorage.getItem(key);
	} catch {
		// No storage: the full card's place stays held.
	}
	if (saved === "bar" || saved === "none") slot.dataset.slot = saved;
}

export const SETUP_SLOT_SCRIPT = `(${showSetupSlot})(${JSON.stringify(SETUP_SLOT_KEY)})`;
