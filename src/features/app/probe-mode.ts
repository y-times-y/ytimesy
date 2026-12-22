/**
 * The hidden probe window (packages/desktop/src/mods/probe-window.ts): the
 * desktop app renders the Customize agent's self-check pictures and measures
 * in a second, never-shown window that loads this same page with `?probe=1`,
 * so nothing in the person's own window moves. The probe page is inert: no
 * live connections, no uploads, no analytics, and a mod frame in it can ask
 * for nothing. The inline boot script (diagnostic-switches.ts) sets
 * `data-probe` on <html> from the address, never saving it.
 */
export const PROBE_QUERY = "probe";
export const PROBE_ATTRIBUTE = "data-probe";

export function probeMode() {
	if (typeof document === "undefined") return false;
	return document.documentElement.hasAttribute(PROBE_ATTRIBUTE);
}
