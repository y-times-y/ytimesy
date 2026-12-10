import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";

/**
 * The desktop app's "Share usage and crash reports" switch lives in Settings >
 * Privacy (replay-choice-setting.tsx). It is on by default and has no card
 * (default-usage-choice.ts). The web keeps its banner.
 */

/** The details shown as the switch's tooltip (docs/diagnostics.md). */
export const USAGE_CHOICE_DETAILS =
	"Event names and counts, and error reports without messages or paths. A crash report can include a memory snapshot of the app, which may contain chat text. Crash reports are kept 30 days. Nothing is collected or sent while this is off.";

/** Whether this page runs in the desktop app; false until after hydration. */
export function useInDesktopApp() {
	const [desktop, setDesktop] = useState(false);
	useEffect(() => setDesktop(desktopBridge() !== null), []);
	return desktop;
}
