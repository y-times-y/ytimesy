import fs from "node:fs";
import path from "node:path";
import type { LocalProvider } from "../../../../src/domain/local-route.ts";
import type { DetectedLogins } from "./logins.ts";

/**
 * Logins found on this computer that the app takes into use by itself, so the
 * model picker lists them with no step in between: the Codex CLI's ChatGPT
 * login and the Grok CLI's login (subscriptions the person already signed in
 * to). Each is tried once. After that, signing out of it in the app keeps it
 * out: it is not adopted again. An API key in the environment is never
 * adopted by itself (it bills per use); Settings still offers it as "Use this key".
 */
export type AutoSource = "codex-cli" | "grok-cli";

export type AutoRecord = Partial<Record<AutoSource, true>>;

/** The sources to adopt now: found here, not in use, and never tried before. */
export function autoSources(
	logins: DetectedLogins,
	inUse: readonly LocalProvider[],
	record: AutoRecord,
): AutoSource[] {
	const sources: AutoSource[] = [];
	if (logins.codexCli.login && !inUse.includes("codex") && !record["codex-cli"])
		sources.push("codex-cli");
	if (logins.grokCli.login && !inUse.includes("xai") && !record["grok-cli"])
		sources.push("grok-cli");
	return sources;
}

const FILE = "auto-logins.json";

export function readAutoRecord(userData: string): AutoRecord {
	try {
		const parsed: unknown = JSON.parse(
			fs.readFileSync(path.join(userData, FILE), "utf8"),
		);
		if (!parsed || typeof parsed !== "object") return {};
		const object = parsed as Record<string, unknown>;
		return {
			...(object["codex-cli"] === true ? { "codex-cli": true as const } : {}),
			...(object["grok-cli"] === true ? { "grok-cli": true as const } : {}),
		};
	} catch {
		return {};
	}
}

export function writeAutoRecord(userData: string, record: AutoRecord) {
	try {
		fs.mkdirSync(userData, { recursive: true });
		fs.writeFileSync(path.join(userData, FILE), JSON.stringify(record));
	} catch {
		// Not written: it is tried again next launch, which is harmless.
	}
}
