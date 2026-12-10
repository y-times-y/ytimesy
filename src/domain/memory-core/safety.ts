import { memoryEntryText } from "../memory-edit";
import type { MemoryFiles } from "../memory-repo";
import { findPastedSecrets } from "../pasted-secrets";
import { redactSecrets } from "../redact-secrets";

/** Longest entry an agent saves; the save hook's prompt asks for no more. */
export const MEMORY_AGENT_ENTRY_MAX = 300;
/** Topic files a memory may hold; past it a new topic is refused, lines still go to existing ones. */
export const MEMORY_FILES_MAX = 200;
/** Lines one topic file may hold. */
export const MEMORY_FILE_LINES_MAX = 400;

export type MemoryCheck = { ok: true } | { ok: false; error: string };

const GIT_SHA = /\b[0-9a-f]{40}\b/g;

/** Text that looks like a credential: a known token format, NAME_KEY=value, or an opaque secret. */
export function looksLikeSecret(text: string) {
	if (findPastedSecrets(text).length) return true;
	// A commit id is long and opaque but not a secret.
	const plain = text.replaceAll(GIT_SHA, "commit");
	return redactSecrets(plain, plain.length + 64) !== plain;
}

/** An entry an agent wants to save: plain text, no secret, within the cap. */
export function checkAgentEntry(text: string): MemoryCheck {
	if (!text.trim())
		return { ok: false, error: "Write what should be remembered." };
	if (looksLikeSecret(text))
		return {
			ok: false,
			error:
				"This looks like a secret or credential (a key, token, password or .env value). Memory never stores those; keep it in the project's secrets and save only a note that it exists.",
		};
	const flat = text.replaceAll(/\s+/g, " ").trim();
	if (flat.length > MEMORY_AGENT_ENTRY_MAX)
		return {
			ok: false,
			error: `Keep an entry under ${MEMORY_AGENT_ENTRY_MAX} characters: one fact or rule per entry.`,
		};
	if (!memoryEntryText(flat))
		return {
			ok: false,
			error: "That text ends like line metadata; reword the end.",
		};
	return { ok: true };
}

/** Whether `path` may be created: a new topic file counts against the cap. */
export function checkFileCount(files: MemoryFiles, path: string): MemoryCheck {
	if (path in files) return { ok: true };
	const topics = Object.keys(files).filter(
		(name) => name.endsWith(".md") && name !== "MEMORY.md",
	).length;
	return topics >= MEMORY_FILES_MAX
		? {
				ok: false,
				error: `Memory already holds ${MEMORY_FILES_MAX} topic files; add this to an existing topic.`,
			}
		: { ok: true };
}
