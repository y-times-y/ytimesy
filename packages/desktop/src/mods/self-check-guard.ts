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
	 * The change on the page judged against `before` (the last good version);
	 * `narrow`: also at a narrow window width.
	 */
	check(before: ModsSnapshot): Promise<SelfCheckResult>;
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

type Turn = {
	attempts: number;
	/** The window before the turn changed anything. */
	before: string | null;
	/** The last result, so a tool call that changed nothing is not checked again. */
	lastStatus: string | null;
	settled: boolean;
};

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
}) {
	const max = input.maxAttempts ?? MAX_FINISH_ATTEMPTS;
	const turns = new Map<string, Turn>();
	const turnOf = (turnId: string) => {
		let turn = turns.get(turnId);
		if (!turn) {
			turn = { attempts: 0, before: null, lastStatus: null, settled: false };
			turns.set(turnId, turn);
			// A long session keeps only recent turns.
			if (turns.size > 50) {
				const oldest = turns.keys().next().value;
				if (oldest !== undefined) turns.delete(oldest);
			}
		}
		return turn;
	};
	const check = async () => {
		const page = input.page();
		if (!page) return null;
		return page.check(await input.lastGood());
	};

	return {
		/** The turn begins: the picture before it, and a clean slate for page errors. */
		async start(turnId: string) {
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
			const result = await check().catch(() => null);
			if (!result) return null;
			const page = input.page();
			if (result.ok) {
				turn.settled = true;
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
