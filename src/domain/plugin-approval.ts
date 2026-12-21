/**
 * The approval card for a plugin an agent wrote (desktop). A plugin has full
 * access to this computer, so it never runs until the person clicks Approve
 * on this card, or has chosen "Always approve plugins". The card is for one
 * plugin and its code as it is now; changed code asks again.
 */
export type PluginApprovalRequest = {
	/** Unguessable; the answer must name it. */
	readonly id: string;
	readonly folder: string;
	readonly name: string;
	readonly description: string;
	/** What its code says it registers or publishes (read from the file, not run). */
	readonly tools: readonly string[];
	readonly hooks: readonly string[];
	readonly dataKeys: readonly string[];
	readonly handlers: readonly string[];
	/** Where its code is, for "Open code". */
	readonly file: string;
};

export type PluginApprovalAnswer = "approve" | "always" | "decline";

/** A plugin's own code, read for the card: what it registers and publishes (names only; never run). */
export function pluginCodeFacts(code: string) {
	const found = (pattern: RegExp) =>
		[
			...new Set(
				[...code.matchAll(pattern)].map((match) => match[1] as string),
			),
		].slice(0, 12);
	return {
		tools: found(/tools\.register\(\s*\{[^}]*?name:\s*["'`]([\w.-]+)["'`]/g),
		hooks: found(/hooks\.on\(\s*["'`]([\w.-]+)["'`]/g),
		dataKeys: found(/data\.publish\(\s*["'`]([\w.-]+)["'`]/g),
		handlers: found(/data\.handle\(\s*["'`]([\w.-]+)["'`]/g),
	};
}
