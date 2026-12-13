/**
 * The Customize chat's visual self-check, as the page, the desktop app's
 * main process and the local runner share it (features/mods/self-check.ts
 * runs the checks; packages/desktop/src/mods/self-check-guard.ts decides).
 */

export type SelfCheckKind =
	| "visible"
	| "control"
	| "contrast"
	| "clipped"
	| "overlap"
	| "glyphs"
	| "errors"
	| "narrow";

export type SelfCheckProblem = {
	readonly kind: SelfCheckKind;
	/** Stable across runs on the same page: the before/after comparison matches on it. */
	readonly key: string;
	/** One plain line for the agent (and the person, when the change goes back). */
	readonly detail: string;
};

export type SelfCheckResult = {
	readonly ok: boolean;
	readonly problems: readonly SelfCheckProblem[];
	/** What was looked at, so a pass is not empty. */
	readonly looked: { readonly controls: number; readonly texts: number };
};

/** The standard screens `look` can show. */
export const LOOK_SCREENS = [
	"chat",
	"sidebar",
	"right-panel",
	"settings",
	"narrow",
] as const;
export type LookScreen = (typeof LOOK_SCREENS)[number];

/** Window width for the narrow checks and the narrow screen (the window's minimum is 480). */
export const NARROW_WIDTH = 560;

/** The end of a Customize turn that changed something, for the person. */
export type CustomizeReview = {
	readonly turnId: string;
	/** kept: the change passed and stays (Undo takes it away); reverted: it went back by itself. */
	readonly outcome: "kept" | "reverted";
	/** JPEG, base64: the window before the turn, and after it (when it went back: the change that was caught). */
	readonly before: string | null;
	readonly after: string | null;
	/** Why it went back (the self-check's findings). */
	readonly problems: readonly string[];
	/** Finishes the self-check sent back before this one (fix rounds). */
	readonly attempts: number;
};

/** The page's self-check entry, set on `window` by the desktop app's page (self-check-host.ts). */
export const SELF_CHECK_GLOBAL = "__ytimesySelfCheck";

/** The tool the Customize chat's agent calls to see its work. */
export const LOOK_TOOL = {
	name: "look",
	description:
		"See the ytimesy app on this computer as the person sees it: pictures of standard screens with and without your pending change, and the self-check's findings. Call it after every change and before you finish.",
	inputSchema: {
		type: "object",
		properties: {
			screens: {
				type: "array",
				items: { type: "string", enum: [...LOOK_SCREENS] },
				description:
					"Which screens to show (default: chat). chat: the open chat; sidebar; right-panel; settings; narrow: a narrow window.",
			},
		},
		additionalProperties: false,
	},
} as const;
