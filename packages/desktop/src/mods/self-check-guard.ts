import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import type {
	CustomizeReview,
	LookScreen,
	SelfCheckResult,
} from "../../../../src/domain/mods-self-check.ts";
import { LOOK_SCREENS } from "../../../../src/domain/mods-self-check.ts";

/** What the guard needs from the app's page (self-check-page.ts in the app; fakes in tests). */
export type SelfCheckPage = {
	/** A Customize turn starts: page errors from before it no longer count. */
	begin(): Promise<void>;
	/**
	 * The change on the page judged against `before` (the last good version).
	 * `narrow`: also at a narrow window width, which squeezes the person's
	 * window for a moment (an emulated viewport): asked only when the turn
	 * is about to end, never after each file the agent writes.
	 */
	check(
		before: ModsSnapshot,
		options?: { readonly narrow?: boolean },
	): Promise<SelfCheckResult>;
	/** A picture of the window as it is (JPEG, base64), or null when none can be taken. */
	capture(): Promise<string | null>;
	/** Puts a standard screen up; the returned function puts things back. */
	show(screen: LookScreen): Promise<() => Promise<void>>;
	/** Shows the page as `before` had it (null: as it is now again), without touching files. */
	preview(before: ModsSnapshot | null): Promise<void>;
};

export type LookImage = { readonly label: string; readonly base64: string };
export type LookResult = {
	readonly text: string;
	readonly images: readonly LookImage[];
};

/** Attempts at finishing with failing checks before the change goes back by itself. */
export const MAX_FINISH_ATTEMPTS = 3;

/** Finishes refused for want of a look or a re-look; after this many the turn is let go, so it stays bounded. */
export const MAX_LOOK_REFUSALS = 3;
/** Critique rounds (compare with the request, name flaws, fix, look again) before a turn may finish. */
export const MAX_CRITIQUE_ROUNDS = 2;

/** Counts since the app started: whether `look` ran in turns that changed something. No content, no ids. */
export type CustomizeStats = {
	readonly changedTurns: number;
	readonly turnsWithLook: number;
	readonly looks: number;
	readonly refusals: number;
	readonly critiqueRounds: number;
};

/** What a turn has changed so far, as the guard sizes it (from the folder's pending change, never from the model). */
export type ChangeSize = {
	/** Files changed or added. */
	readonly files: number;
	/** Lines added plus removed. */
	readonly lines: number;
	/** A mod (<name>/mod.json) that is new: a panel, band, background or art layer. */
	readonly newMod: boolean;
	/** Custom properties (--name: value) the change sets: a theme sets many. */
	readonly themeVars: number;
};

/** A change this size gets the critique round: a theme, a new mod, 3+ files, more than ~60 lines. */
export const BIG_CHANGE = { files: 3, lines: 60, themeVars: 8 } as const;

export function isBigChange(size: ChangeSize) {
	return (
		size.newMod ||
		size.files >= BIG_CHANGE.files ||
		size.lines > BIG_CHANGE.lines ||
		size.themeVars >= BIG_CHANGE.themeVars
	);
}

type Turn = {
	attempts: number;
	/** `look` calls this turn. */
	looks: number;
	/** The agent changed the app after its last look. */
	editedSinceLook: boolean;
	/** The agent changed the app after the last critique request. */
	editedSinceCritique: boolean;
	/** `look` calls since the last critique request. */
	looksSinceCritique: number;
	critiques: number;
	refusals: number;
	/** The window before the turn changed anything. */
	before: string | null;
	/** The last result, so a tool call that changed nothing is not checked again. */
	lastStatus: string | null;
	settled: boolean;
};

/** These always change the app; bash and app_customize may only read, so they count when the folder's status moved. */
const ALWAYS_EDITS = new Set(["write", "edit", "apply_patch"]);

const CHANGING_TOOLS = new Set([
	"write",
	"edit",
	"bash",
	"apply_patch",
	// Any chat changes the app through this tool, not by editing the folder.
	"app_customize",
]);

/** The problems for the agent; with an attempt, also where it stands before the change goes back. */
function failureNote(
	result: SelfCheckResult,
	attempt?: { readonly n: number; readonly max: number },
) {
	const lines = result.problems
		.slice(0, 12)
		.map((problem) => `- [${problem.kind}] ${problem.detail}`);
	return [
		`Self-check failed${attempt ? ` (attempt ${attempt.n} of ${attempt.max})` : ""}: your change leaves the app hard to read or use.`,
		...lines,
		!attempt || attempt.n < attempt.max
			? `Fix these, call look to see the result, then finish. If you cannot fix them, remove your change.${attempt ? ` After ${attempt.max} failed attempts the app puts the last good version back by itself.` : ""}`
			: "",
	]
		.filter(Boolean)
		.join("\n");
}

function lookRefusal(afterCritique: boolean) {
	return afterCritique
		? "Not finished: look again at the result before you finish. Call look, and compare the picture with the request."
		: "Not finished: you changed the app but did not look at the result after your last change. Call look now, compare the picture with the request, and fix what does not match before you finish.";
}

const CRITIQUE =
	"Before you finish, compare the picture with the request. Is it recognisable at a glance as what was asked, with a clear gradient of depth or light, visible shapes, light and particles, and enough contrast and movement (not a near-flat colour, not a faint glow)? List three concrete visual flaws you can see (spacing, hierarchy, contrast, alignment, flatness, anything accidental or unfinished), fix them, then call look again. If, after the look, there is truly nothing left to fix, finish.";

function passNote(result: SelfCheckResult) {
	return `Self-check passed: ${result.looked.controls} controls and ${result.looked.texts} texts still readable and usable.`;
}

/**
 * The Customize chat's guard: checks the page after every change the agent
 * makes, keeps the turn from finishing while checks fail, puts the last
 * good version back after MAX_FINISH_ATTEMPTS, and ends each turn that
 * changed something with before/after pictures for the person.
 */
export function createCustomizeGuard(input: {
	readonly page: () => SelfCheckPage | null;
	/** The mods folder has changes not yet saved as a version. */
	readonly dirty: () => Promise<boolean>;
	/** A cheap fingerprint of the folder's unsaved changes (git status). */
	readonly status: () => Promise<string>;
	/** The last good version (the folder's newest saved version). */
	readonly lastGood: () => Promise<ModsSnapshot>;
	/** Puts the last good version back (drops the unsaved changes). */
	readonly revert: () => Promise<void>;
	/** Shows the person the end of the turn. */
	readonly review: (review: CustomizeReview) => void;
	readonly maxAttempts?: number;
	/** The pending change's size (git); big ones get the critique round. */
	readonly size?: () => Promise<ChangeSize>;
	/** "Review big visual changes twice" (Settings): off keeps `look` required but skips the critique. Default on. */
	readonly critique?: () => boolean;
}) {
	const max = input.maxAttempts ?? MAX_FINISH_ATTEMPTS;
	const turns = new Map<string, Turn>();
	/** The folder's change (its status) the narrow width was last checked on. */
	let narrowChecked: string | null = null;
	/** The turn `start` last began: `look` carries no turn id of its own. */
	let current: string | null = null;
	const stats = {
		changedTurns: 0,
		turnsWithLook: 0,
		looks: 0,
		refusals: 0,
		critiqueRounds: 0,
	};
	/** A turn that changed something ends: counted once. */
	const conclude = (turn: Turn) => {
		stats.changedTurns++;
		if (turn.looks > 0) stats.turnsWithLook++;
		stats.looks += turn.looks;
		stats.refusals += turn.refusals;
		stats.critiqueRounds += turn.critiques;
	};
	const turnOf = (turnId: string) => {
		let turn = turns.get(turnId);
		if (!turn) {
			turn = {
				attempts: 0,
				looks: 0,
				editedSinceLook: false,
				editedSinceCritique: false,
				looksSinceCritique: 0,
				critiques: 0,
				refusals: 0,
				before: null,
				lastStatus: null,
				settled: false,
			};
			turns.set(turnId, turn);
			// A long session keeps only recent turns.
			if (turns.size > 50) {
				const oldest = turns.keys().next().value;
				if (oldest !== undefined) turns.delete(oldest);
			}
		}
		return turn;
	};
	/** Wide only unless `narrow`: the narrow width squeezes the visible window, so it is checked once, as the turn ends. */
	const check = async (narrow = false) => {
		const page = input.page();
		if (!page) return null;
		return page.check(await input.lastGood(), { narrow });
	};

	/**
	 * Whether a turn whose checks pass may finish: it must have looked after its
	 * last change. A big change (isBigChange) then gets one critique request, and
	 * a second (at most MAX_CRITIQUE_ROUNDS) only when the agent changed something
	 * in between; each is answered with another look. A model that ignores the
	 * asks is let go after MAX_LOOK_REFUSALS, so the turn stays bounded.
	 * Returns what to tell it.
	 */
	const lookGate = async (turn: Turn): Promise<string | null> => {
		const refuse = (afterCritique: boolean) => {
			if (turn.refusals >= MAX_LOOK_REFUSALS) return null;
			turn.refusals++;
			return lookRefusal(afterCritique);
		};
		const afterCritique = turn.critiques > 0;
		if (turn.looks === 0 || turn.editedSinceLook)
			return refuse(afterCritique && turn.looks > 0);
		if (afterCritique && turn.looksSinceCritique === 0) return refuse(true);
		// A small tweak finishes after its look; so does everything when the setting is off.
		if (input.critique && !input.critique()) return null;
		if (
			turn.critiques < MAX_CRITIQUE_ROUNDS &&
			(turn.critiques === 0 || turn.editedSinceCritique) &&
			(turn.critiques > 0 ||
				(await input.size?.().then(isBigChange, () => false)))
		) {
			turn.critiques++;
			turn.looksSinceCritique = 0;
			turn.editedSinceCritique = false;
			return CRITIQUE;
		}
		return null;
	};

	return {
		/** Counts of turns and looks so far, for the app's diagnostics. */
		stats: (): CustomizeStats => ({ ...stats }),

		/** The turn begins: the picture before it, and a clean slate for page errors. */
		async start(turnId: string) {
			current = turnId;
			const turn = turnOf(turnId);
			if (turn.before !== null) return;
			const page = input.page();
			if (!page) return;
			await page.begin().catch(() => undefined);
			turn.before = (await page.capture().catch(() => null)) ?? "";
		},

		/** After a tool call: the agent's change checked on the page, as feedback for its next step. */
		async afterTool(turnId: string, tool: string): Promise<string | null> {
			if (!CHANGING_TOOLS.has(tool)) return null;
			const turn = turnOf(turnId);
			const status = await input.status().catch(() => "");
			if (ALWAYS_EDITS.has(tool) || status !== turn.lastStatus) {
				turn.editedSinceLook = true;
				turn.editedSinceCritique = true;
			}
			if (status === turn.lastStatus) return null;
			turn.lastStatus = status;
			const result = await check().catch(() => null);
			if (!result) return null;
			// A pass needs nothing from the agent: only findings come back.
			return result.ok ? null : failureNote(result);
		},

		/**
		 * The agent wants to finish: null lets it, a note sends it back to work.
		 * After `max` failed attempts the change goes back by itself and the
		 * person is told why.
		 */
		async beforeFinish(turnId: string): Promise<string | null> {
			const turn = turnOf(turnId);
			if (turn.settled) return null;
			if (!(await input.dirty().catch(() => false))) return null;
			// A turn continued after the app's own notice is a new turn: the narrow width is remembered by what was checked.
			const fingerprint = await input.status().catch(() => "");
			const narrow = fingerprint !== narrowChecked;
			// Tried once per change, whatever came of it: a squeeze is never repeated for the same change.
			if (narrow) narrowChecked = fingerprint;
			const result = await check(narrow).catch(() => null);
			if (!result) return null;
			const page = input.page();
			if (result.ok) {
				// Seen after the last change, then critiqued: the turn may end.
				const note = await lookGate(turn);
				if (note) return note;
				turn.settled = true;
				conclude(turn);
				input.review({
					turnId,
					outcome: "kept",
					before: turn.before || null,
					after: (await page?.capture().catch(() => null)) ?? null,
					problems: [],
					attempts: turn.attempts,
				});
				return null;
			}
			turn.attempts++;
			if (turn.attempts < max)
				return failureNote(result, { n: turn.attempts, max });
			turn.settled = true;
			conclude(turn);
			// The picture of what was caught, then the last good version back.
			const caught = (await page?.capture().catch(() => null)) ?? null;
			await input.revert();
			input.review({
				turnId,
				outcome: "reverted",
				before: turn.before || null,
				after: caught,
				problems: result.problems.map((problem) => problem.detail),
				attempts: turn.attempts,
			});
			return null;
		},

		/** The `look` tool: pictures of standard screens, with and without the pending change. */
		async look(screens: readonly LookScreen[]): Promise<LookResult> {
			const turn = current ? turnOf(current) : null;
			if (turn) {
				turn.looks++;
				turn.looksSinceCritique++;
				turn.editedSinceLook = false;
				// What bash or app_customize leave behind from here on is compared with this.
				turn.lastStatus = await input.status().catch(() => turn.lastStatus);
			}
			const page = input.page();
			if (!page)
				return {
					text: "The app's window is not open, so there is nothing to look at.",
					images: [],
				};
			const wanted = screens.length
				? screens.filter((screen) => LOOK_SCREENS.includes(screen))
				: (["chat"] as const);
			const lastGood = await input.lastGood();
			const changed = await input.dirty().catch(() => false);
			const images: LookImage[] = [];
			for (const screen of wanted) {
				const restore = await page.show(screen);
				try {
					const now = await page.capture();
					if (now)
						images.push({ label: `${screen}, with your change`, base64: now });
					if (changed) {
						await page.preview(lastGood);
						const without = await page.capture();
						await page.preview(null);
						if (without)
							images.push({
								label: `${screen}, without your change`,
								base64: without,
							});
					}
				} finally {
					await restore();
				}
			}
			const result = changed ? await check().catch(() => null) : null;
			return {
				text: [
					`Pictures: ${images.map((image) => image.label).join("; ") || "none (the window could not be captured)"}.`,
					changed
						? result
							? result.ok
								? passNote(result)
								: failureNote(result)
							: ""
						: "No unsaved change: the pictures show the current version.",
				]
					.filter(Boolean)
					.join("\n"),
				images,
			};
		},
	};
}

export type CustomizeGuard = ReturnType<typeof createCustomizeGuard>;
