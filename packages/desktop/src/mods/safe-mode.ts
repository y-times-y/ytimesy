import fs from "node:fs";
import path from "node:path";
import type {
	SafeModeReason,
	SafeModeState,
} from "../../../../src/domain/mods-bridge.ts";
import { type Crash, crashPlan } from "../crash-recovery.ts";

/**
 * Safe mode turns every customization off in one step: user styles, mods and
 * full-access plugins. Four ways in, each reachable whatever a change did to the page:
 * - the Help menu or Settings (kept until turned off);
 * - the keyboard shortcut (SAFE_MODE_ACCELERATOR), read by the main process
 *   before the page sees the keys, so a page that hides everything cannot block it;
 * - the `--safe-mode` launch flag (this launch only);
 * - automatically, when the page crashes again soon after a crash while
 *   customizations are on (kept until turned off).
 */
export const SAFE_MODE_FLAG = "--safe-mode";

type Saved = { readonly safeMode: SafeModeReason | null };

export function readSavedSafeMode(file: string): Saved {
	try {
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Saved>;
		const reason = value.safeMode;
		return {
			safeMode:
				reason === "menu" ||
				reason === "crashes" ||
				reason === "settings" ||
				reason === "shortcut"
					? reason
					: null,
		};
	} catch {
		return { safeMode: null };
	}
}

export function saveSafeMode(file: string, reason: SafeModeReason | null) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	// The flag lasts one launch: it is never saved.
	const saved = reason === "flag" ? null : reason;
	fs.writeFileSync(file, JSON.stringify({ safeMode: saved }));
}

/** At launch: the flag turns it on for this launch; otherwise the saved choice holds. */
export function safeModeAtLaunch(
	argv: readonly string[],
	saved: Saved,
): SafeModeState {
	if (argv.includes(SAFE_MODE_FLAG)) return { on: true, reason: "flag" };
	return saved.safeMode
		? { on: true, reason: saved.safeMode }
		: { on: false, reason: null };
}

/**
 * A repeat crash (crashPlan would ask) while customizations are on: turn them
 * off and reload, instead of asking. With them off already, the usual
 * question stands.
 */
export function safeModeAfterCrash(
	crashes: readonly Crash[],
	now: number,
	state: { readonly safeMode: SafeModeState; readonly customizations: number },
): boolean {
	if (state.safeMode.on || state.customizations === 0) return false;
	return crashPlan(crashes, now).action === "ask";
}

export {
	isSafeModeShortcut,
	SAFE_MODE_ACCELERATOR,
} from "./safe-mode-shortcut.ts";
