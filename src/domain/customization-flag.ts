/**
 * "Make the app your own" (user styles, sandboxed mods, full-access plugins)
 * is behind one server-decided flag, `customization`. The server setting
 * `YTIMESY_CUSTOMIZATION_USERS` names who gets it: `*` for everyone, or user
 * ids and emails, comma separated. Unset or empty (production's default):
 * nobody, and the page, the desktop app and the server show and run none of
 * it. Local dev and the e2e stack set it.
 *
 * New customization code checks the flag at its entry point: on the page
 * `useCustomizationOn()` / `customizationBridge()` (features/mods/
 * customization-flag.tsx), on the server `requireCustomization()`
 * (server/customization-gate.ts). The desktop app starts its mods service
 * (folder watcher, plugin processes, plugin tools) only when the page first
 * asks for it, which the page does only with the flag on.
 */
export const CUSTOMIZATION_SETTING = "YTIMESY_CUSTOMIZATION_USERS";

function entriesOf(setting: string | undefined): readonly string[] {
	return (setting ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
}

/** Whether anyone at all can have it (no session lookup needed when not). */
export function customizationMayBeOn(setting: string | undefined): boolean {
	return entriesOf(setting).length > 0;
}

/** Whether this person (null: signed out) gets customization. */
export function customizationEnabledFor(
	setting: string | undefined,
	user: { readonly id: string; readonly email?: string | null } | null,
): boolean {
	const entries = entriesOf(setting);
	if (entries.includes("*")) return true;
	if (!user) return false;
	const email = user.email?.trim().toLowerCase();
	return entries.some(
		(entry) =>
			entry === user.id ||
			(Boolean(email) && entry.includes("@") && entry.toLowerCase() === email),
	);
}
