import { ApiError, call } from "@/lib/api";
import { TRAINING_POLICY_SHOWN } from "@/lib/config";
import { openSheet } from "@/lib/open-sheet";
import { readStored, writeStored } from "@/lib/storage";
import { useApp } from "./app";

/** This account's yes on this phone; signing out forgets it with the rest. */
const KEY = "ai-permission";
/** The server's answer to a training policy newer than this app's words. */
const POLICY_CHANGED = 409;

/** The yes itself: storage has it only a moment later. */
let allowed = false;
let asking: {
	readonly answer: Promise<boolean>;
	settle(yes: boolean): void;
} | null = null;

/**
 * Whether what the person writes may go to an AI company. Asked once, in a
 * sheet, before the first message; closing the sheet is a no for now.
 */
export async function mayReachAi(): Promise<boolean> {
	if (allowed || readStored<boolean>(KEY) === true) return true;
	if (asking) return asking.answer;
	let settle: (yes: boolean) => void = () => undefined;
	const answer = new Promise<boolean>((resolve) => {
		settle = resolve;
	});
	asking = { answer, settle };
	openSheet("/ai-permission").catch(() => settlePermission(false));
	return answer;
}

export function settlePermission(yes: boolean) {
	if (yes) {
		allowed = true;
		writeStored(KEY, true);
	}
	asking?.settle(yes);
	asking = null;
}

/** The next account on this phone is asked for itself. */
useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) {
		allowed = false;
		settlePermission(false);
	}
});

/**
 * Where "Help improve ytimesy" starts: on, but off in the EU, EEA, UK and
 * Switzerland. Null when it is not to be asked: this account already chose,
 * or that could not be read, and then nothing is recorded and it stays as it is.
 */
export async function trainingChoiceStart(): Promise<boolean | null> {
	try {
		const [{ answered }, { strict }] = await Promise.all([
			call<{ answered: boolean }>("cloudConsent", {}),
			call<{ strict: boolean }>("privacyRegion", {}),
		]);
		return answered ? null : !strict;
	} catch {
		return null;
	}
}

/** Records the shown choice. An account that already chose keeps its choice. */
export async function saveTrainingChoice(enabled: boolean) {
	try {
		await call("answerCloudConsent", {
			enabled,
			policyVersion: TRAINING_POLICY_SHOWN,
		});
	} catch (error) {
		// This app shows an older policy: no yes to the new one, and no message held up.
		if (error instanceof ApiError && error.status === POLICY_CHANGED) return;
		throw error;
	}
}
