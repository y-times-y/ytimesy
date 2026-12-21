/**
 * Three switches to bisect a browser crash by hand (Chrome "Aw, Snap! Error
 * code: 5"): Lite rendering (no GPU- or compositor-heavy styling), No live
 * updates (no hub socket, no timed revalidation) and Static transcript (only
 * the last 40 rows). Each is on when localStorage holds "1" or the address
 * has ?lite=1, ?nolive=1 or ?static=1 (which also saves it). The inline boot
 * script shows them as <html> data attributes before the first paint.
 */
export const DIAGNOSTIC_SWITCHES = [
	{ name: "lite", attribute: "data-lite", query: "lite" },
	{ name: "nolive", attribute: "data-nolive", query: "nolive" },
	{ name: "static", attribute: "data-static", query: "static" },
] as const;

export type DiagnosticSwitchName = (typeof DIAGNOSTIC_SWITCHES)[number]["name"];

export const STATIC_TRANSCRIPT_ROWS = 40;
const storageKey = (name: DiagnosticSwitchName) => `ytimesy-diagnostic-${name}`;

export function diagnosticSwitchOn(name: DiagnosticSwitchName) {
	if (typeof document === "undefined") return false;
	// The hidden probe window never holds a live connection or a timed refresh.
	if (name === "nolive" && document.documentElement.hasAttribute("data-probe"))
		return true;
	return document.documentElement.hasAttribute(
		DIAGNOSTIC_SWITCHES.find((entry) => entry.name === name)?.attribute ?? "",
	);
}

export function setDiagnosticSwitch(name: DiagnosticSwitchName, on: boolean) {
	try {
		if (on) localStorage.setItem(storageKey(name), "1");
		else localStorage.removeItem(storageKey(name));
	} catch {}
	const attribute = DIAGNOSTIC_SWITCHES.find(
		(entry) => entry.name === name,
	)?.attribute;
	if (attribute) {
		if (on) document.documentElement.setAttribute(attribute, "1");
		else document.documentElement.removeAttribute(attribute);
	}
}

/** The newest rows only, when the Static transcript switch is on. */
export function staticTranscriptRows<Row>(rows: readonly Row[], on: boolean) {
	return on && rows.length > STATIC_TRANSCRIPT_ROWS
		? rows.slice(-STATIC_TRANSCRIPT_ROWS)
		: rows;
}

function diagnosticBoot() {
	try {
		const query = new URLSearchParams(location.search);
		// The hidden probe window (probe-mode.ts): on for this load only, never saved.
		if (query.get("probe") === "1")
			document.documentElement.setAttribute("data-probe", "1");
		for (const [name, attribute] of [
			["lite", "data-lite"],
			["nolive", "data-nolive"],
			["static", "data-static"],
		]) {
			const key = `ytimesy-diagnostic-${name}`;
			const asked = query.get(name);
			if (asked === "1") localStorage.setItem(key, "1");
			else if (asked === "0") localStorage.removeItem(key);
			if (localStorage.getItem(key) === "1")
				document.documentElement.setAttribute(attribute, "1");
		}
	} catch {}
}

export const DIAGNOSTIC_BOOT_SCRIPT = `(${diagnosticBoot.toString()})()`;
