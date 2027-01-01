import type { CheckedCall } from "./mod-bridge-protocol";
import type { ModCapability, WebModManifest } from "./mod-manifest";

/**
 * Parts of the app a mod can draw instead of the built-in one (mod API 2).
 * The mod's page runs in the same sandboxed frame as every mod page; the app
 * hands it the data it shows (`part.input`) and does what it asks only
 * through app actions (open a thread, open a file), each checked against the
 * manifest. The built-in part stays mounted under it: a crash or a page that
 * never loads shows the built-in part again, with its state as it was.
 *
 * "decorate" keeps the built-in part and adds the mod's page above it.
 *
 * Not the composer: it owns the draft, attachments, mentions, slash
 * commands, model choice and send, and a sandboxed frame cannot hold focus
 * and IME input for the page's own text area. Replacing it needs a draft and
 * attachment API the app keeps on a crash, plus keyboard and focus handoff.
 */

export const PART_KINDS = [
	"thread-list",
	"new-thread",
	"file-viewer",
	"diff",
	"code-block",
] as const;
export type PartKind = (typeof PART_KINDS)[number];

export const PART_MODES = ["replace", "decorate"] as const;
export type PartMode = (typeof PART_MODES)[number];

/** The oldest mod API that has part slots. */
export const PART_API = 2;

export type PartSlot = {
	readonly type: "part";
	readonly id: string;
	readonly title: string;
	readonly entry: string;
	readonly part: PartKind;
	readonly mode: PartMode;
	/** file-viewer: lower-case extensions without the dot. */
	readonly extensions?: readonly string[];
	/** code-block: lower-case fence languages. */
	readonly languages?: readonly string[];
};

/** What each part needs the manifest to ask for (the person sees it before install). */
const NEEDS: Partial<Record<PartKind, ModCapability>> = {
	"thread-list": "threads.read",
	"file-viewer": "files.read",
	diff: "files.read",
};

const WORD = /^[a-z0-9][a-z0-9+#._-]{0,23}$/;
const MAX_WORDS = 12;

function words(raw: unknown, strip: RegExp): string[] | null {
	if (!Array.isArray(raw)) return null;
	const out: string[] = [];
	for (const item of raw.slice(0, MAX_WORDS)) {
		const word =
			typeof item === "string"
				? item.trim().toLowerCase().replace(strip, "")
				: "";
		if (!WORD.test(word)) return null;
		if (!out.includes(word)) out.push(word);
	}
	return out.length ? out : null;
}

/** A `part` slot's own fields; the shared ones (id, title, entry) are checked by the caller. */
export function parsePartSlot(
	slot: Record<string, unknown>,
	base: { readonly id: string; readonly title: string; readonly entry: string },
	context: {
		readonly where: string;
		readonly api: number;
		readonly capabilities: readonly string[];
	},
	problems: string[],
): PartSlot | null {
	const { where } = context;
	if (context.api < PART_API) {
		problems.push(`${where}: part slots need api ${PART_API}`);
		return null;
	}
	if (slot.part === "composer") {
		problems.push(
			`${where}: the composer can't be replaced; add composer actions or commands instead`,
		);
		return null;
	}
	if (!PART_KINDS.includes(slot.part as PartKind)) {
		problems.push(
			`${where}: unknown part ${JSON.stringify(slot.part)} (one of ${PART_KINDS.join(", ")})`,
		);
		return null;
	}
	const part = slot.part as PartKind;
	const mode = slot.mode ?? "replace";
	if (!PART_MODES.includes(mode as PartMode)) {
		problems.push(`${where}: mode must be "replace" or "decorate"`);
		return null;
	}
	const need = NEEDS[part];
	if (need && !context.capabilities.includes(need))
		problems.push(`${where}: the ${part} part needs the "${need}" capability`);
	const result: PartSlot = {
		type: "part",
		...base,
		part,
		mode: mode as PartMode,
	};
	if (part === "file-viewer") {
		const extensions = words(slot.extensions, /^\./);
		if (!extensions) {
			problems.push(
				`${where}: extensions must list the file types it shows, like ["csv"]`,
			);
			return null;
		}
		return { ...result, extensions };
	}
	if (part === "code-block") {
		const languages = words(slot.languages, /^$/);
		if (!languages) {
			problems.push(
				`${where}: languages must list the code block languages it draws, like ["mermaid"]`,
			);
			return null;
		}
		return { ...result, languages };
	}
	return result;
}

/** The keys a slot draws: one per extension or language, else the part's name. */
export function partKeysOf(slot: PartSlot): string[] {
	if (slot.part === "file-viewer")
		return (slot.extensions ?? []).map((ext) => `file-viewer:${ext}`);
	if (slot.part === "code-block")
		return (slot.languages ?? []).map((lang) => `code-block:${lang}`);
	return [slot.part];
}

/** How Settings names a part key. */
export function partLabel(key: string): string {
	const [kind, detail] = key.split(":");
	if (kind === "thread-list") return "Thread list";
	if (kind === "new-thread") return "New thread screen";
	if (kind === "diff") return "Diff view";
	if (kind === "file-viewer") return `Viewer for .${detail} files`;
	if (kind === "code-block") return `${detail} code blocks`;
	return key;
}

/** The person's pick for a part: a placed slot's key, or the built-in part. */
export const PART_BUILTIN = "builtin";
export type PartChoices = Readonly<Record<string, string>>;

const PART_KEY =
	/^(thread-list|new-thread|diff|file-viewer:[a-z0-9+#._-]{1,24}|code-block:[a-z0-9+#._-]{1,24})$/;
const SLOT_KEY = /^[a-z0-9][a-z0-9-]{0,39}:[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_CHOICES = 64;

/** Stored choices, with anything malformed dropped. */
export function parsePartChoices(raw: unknown): PartChoices {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw).slice(0, MAX_CHOICES))
		if (
			PART_KEY.test(key) &&
			typeof value === "string" &&
			(value === PART_BUILTIN || SLOT_KEY.test(value))
		)
			out[key] = value;
	return out;
}

type PlacedPart = { readonly key: string; readonly slot: PartSlot };

/**
 * Which placed slot draws each part key: the person's pick, else the first
 * mod that offers it (by folder name); none when they picked the built-in
 * part. A pick of a mod that is gone counts as no pick.
 */
export function choosePartDrawers<P extends PlacedPart>(
	parts: readonly P[],
	choices: PartChoices,
): Map<string, P> {
	const offers = new Map<string, P[]>();
	for (const placed of parts)
		for (const key of partKeysOf(placed.slot))
			offers.set(key, [...(offers.get(key) ?? []), placed]);
	const drawers = new Map<string, P>();
	for (const [key, candidates] of offers) {
		const choice = choices[key];
		if (choice === PART_BUILTIN) continue;
		const picked = candidates.find((placed) => placed.key === choice);
		const first = candidates[0];
		if (picked ?? first) drawers.set(key, (picked ?? first) as P);
	}
	return drawers;
}

/** App actions and reads a part's frame may call, each behind a capability. */
export type PartCall =
	| { readonly method: "app.openThread"; readonly id: string }
	| { readonly method: "app.openFile"; readonly path: string }
	| { readonly method: "threads.list" }
	| { readonly method: "threads.superAgents" };

const ID = /^[\w-]{1,100}$/;

export function checkPartCall(
	manifest: WebModManifest,
	method: string,
	params: Record<string, unknown>,
): CheckedCall {
	const has = (capability: string) =>
		(manifest.capabilities as readonly string[]).includes(capability);
	switch (method) {
		case "threads.list":
		case "threads.superAgents":
			return has("threads.read")
				? { ok: true, call: { method } }
				: { ok: false, reason: 'this mod did not ask for "threads.read"' };
		case "app.openThread":
			if (!has("threads.read"))
				return { ok: false, reason: 'this mod did not ask for "threads.read"' };
			return typeof params.id === "string" && ID.test(params.id)
				? { ok: true, call: { method, id: params.id } }
				: { ok: false, reason: "id must be a thread id" };
		case "app.openFile": {
			if (!has("files.read"))
				return { ok: false, reason: 'this mod did not ask for "files.read"' };
			const path = params.path;
			return typeof path === "string" &&
				path.length > 0 &&
				path.length <= 1000 &&
				!path.includes("\0")
				? { ok: true, call: { method, path } }
				: { ok: false, reason: "path must be a file path" };
		}
		default:
			return { ok: false, reason: `${method} is not part of the mod API` };
	}
}
