import { AsyncLocalStorage } from "node:async_hooks";
import {
	maskSecretWindow,
	redactSecretValues,
	secretTextForms,
} from "#/domain/project-secret";

/**
 * The secret values of the running tool call's turn, for code that cuts text
 * before the call's result is redacted (redacted-tools.ts): a cut can run
 * through a value, and what is left of it is not recognised afterwards.
 */
const secrets = new AsyncLocalStorage<readonly string[]>();

export function withTurnSecrets<T>(values: readonly string[], run: () => T) {
	return secrets.run(values, run);
}

const forms = () => secretTextForms(secrets.getStore() ?? []);

/** `text` with the turn's values replaced, to be cut afterwards. */
export function redactedBeforeCut(text: string) {
	return redactSecretValues(text, secrets.getStore() ?? []);
}

/**
 * Put before a script that shows a part of a file (VM_SECRETS_PYTHON): how
 * much of what lies around its cuts to send along. The VM masks the values
 * in its env file itself; the turn knows more (its own tokens, and a
 * read-only helper's machine user cannot read the env file).
 */
export function cutMarginVariable() {
	const longest = forms()[0]?.length ?? 0;
	return longest ? `YTIMESY_CUT_MARGIN=${longest - 1} ` : "";
}

/** What lies on either side of a cut, sent for looking only. */
export type Around = readonly [string, string];

/** The shown part of a script's window; `held` is a tail to show later (see maskSecretWindow). */
export function shownWindow(
	text: string,
	around: Around | undefined,
	options?: { goesOn?: boolean; keepNewlines?: boolean },
) {
	return maskSecretWindow(
		{ before: around?.[0], text, after: around?.[1] },
		forms(),
		options,
	);
}

/** Length as Python counts it, for a cursor into the VM's file. */
export const codePoints = (text: string) => [...text].length;

/** Whether a command's output may end in the middle: still running, stopped or killed. */
export function outputMayGoOn(page: {
	status?: number | "running" | "interrupted";
	stopped?: string | null;
}) {
	return (
		typeof page.status !== "number" || page.status >= 124 || !!page.stopped
	);
}
