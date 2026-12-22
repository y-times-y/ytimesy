import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import type {
	CustomizeReview,
	InspectInput,
	InspectReport,
	LookScreen,
	SelfCheckResult,
} from "../../../../src/domain/mods-self-check.ts";
import {
	HARD_BREAKAGE,
	inspectText,
	LOOK_SCREENS,
} from "../../../../src/domain/mods-self-check.ts";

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
	/** What the page has at a point, for a selector, or as the app map; `screen` is put up first. */
	inspect(input: InspectInput, screen?: LookScreen): Promise<InspectReport>;
	/** Puts a standard screen up; the returned function puts things back. */
	show(screen: LookScreen): Promise<() => Promise<void>>;
	/** Shows the page as `before` had it (null: as it is now again), without touching files. */
	preview(before: ModsSnapshot | null): Promise<void>;
	/** The turn is over: the hidden window the checks and pictures were made in is closed (the next use opens it again). */
	release?(): void;
};

export type LookImage = { readonly label: string; readonly base64: string };
export type LookResult = {
	readonly text: string;
	readonly images: readonly LookImage[];
};

/** Counts since the app started: whether `look` ran in turns that changed something. No content, no ids. */
export type CustomizeStats = {
	readonly changedTurns: number;
	readonly turnsWithLook: number;
	readonly looks: number;
	readonly inspects: number;
};

type Turn = {
	looks: number;
	inspects: number;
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

/** What the self-check found, as information for the agent (never a gate). */
function findingsNote(result: SelfCheckResult) {
	const lines = result.problems
		.slice(0, 12)
		.map((problem) => `- [${problem.kind}] ${problem.detail}`);
	const hard = result.problems.some((problem) =>
		HARD_BREAKAGE.includes(problem.kind),
	);
	return [
		`Self-check found ${result.problems.length} thing${result.problems.length === 1 ? "" : "s"} in the app with your change:`,
		...lines,
		hard
			? "The page is broken by this. If it is still broken when your turn ends, the app puts the last good version back."
			: "These are notes for you; finish whenever you are happy with it.",
	].join("\n");
}

function passNote(result: SelfCheckResult) {
	return `Self-check: no findings (${result.looked.controls} controls and ${result.looked.texts} texts readable and usable).`;
}

type Files = Pick<ModsSnapshot, "styles" | "mods">;

/** Which screen a change shows on, by what its files name. The sidebar's and the panel's pictures have the chat in them too. */
const SCREEN_OF: readonly (readonly [LookScreen, RegExp])[] = [
	[
		"sidebar",
		/sidebar|thread-(row|list)|super-agent-row|--list-|--app-(canvas|ink|row-height)/,
	],
	["right-panel", /right-panel|panel\.tab|workspace-inspector|--app-panel-bg/],
	["settings", /data-slot=\\*["']?settings/],
];

type PluginChange = NonNullable<CustomizeReview["plugins"]>[number];

/** What the folder's unsaved changes are, by the files that differ from the last good version. */
function changesOf(now: Files, before: Files) {
	const byName = (files: Files) =>
		new Map<string, { text: string; manifest: Record<string, unknown> | null }>(
			[
				...files.styles.map(
					(style) =>
						[
							style.path,
							{ text: JSON.stringify(style), manifest: null },
						] as const,
				),
				...(files.mods ?? []).map((mod) => {
					let manifest: Record<string, unknown> = {};
					try {
						manifest = Object(JSON.parse(mod.files["mod.json"] ?? "{}"));
					} catch {
						// A broken manifest: treated as a mod with no slots.
					}
					return [
						`${mod.folder}/`,
						{ text: JSON.stringify(mod), manifest },
					] as const;
				}),
			],
		);
	const old = byName(before);
	const current = byName(now);
	const texts: string[] = [];
	const plugins: PluginChange[] = [];
	let visible = false;
	// The page can be shown without a style or a theme, not without a mod that draws.
	let canShowBefore = true;
	for (const name of new Set([...old.keys(), ...current.keys()])) {
		const was = old.get(name);
		const is = current.get(name);
		if (was?.text === is?.text) continue;
		const manifest = (is ?? was)?.manifest ?? null;
		if (manifest?.kind === "plugin") {
			plugins.push({
				name: String(manifest.name ?? name.slice(0, -1)),
				change: !was ? "added" : !is ? "removed" : "updated",
			});
			continue;
		}
		visible = true;
		texts.push(was?.text ?? "", is?.text ?? "");
		if (!manifest) continue;
		const slots = Array.isArray(manifest.slots) ? manifest.slots : [];
		if (!slots.length || slots.some((slot) => Object(slot).type !== "theme"))
			canShowBefore = false;
	}
	const changed = texts.join("\n");
	const found = SCREEN_OF.filter(([, names]) => names.test(changed));
	const screens: LookScreen[] = found.length
		? found.map(([screen]) => screen)
		: ["chat"];
	return { screens, plugins, visible, canShowBefore };
}

/** What the pictures leave out, so the agent need not guess why something is missing from one. */
function screensNote(shown: readonly LookScreen[]) {
	const others = LOOK_SCREENS.filter((screen) => !shown.includes(screen)).map(
		(screen) =>
			screen === "sidebar" || screen === "right-panel"
				? `${screen} (opened)`
				: screen,
	);
	return [
		shown.includes("chat")
			? "chat is the window as the person has it: a closed sidebar or right panel is not in it."
			: "",
		others.length
			? `Not shown: ${others.join(", ")} (name them in screens).`
			: "",
	]
		.filter(Boolean)
		.join(" ");
}

/**
 * The Customize chat's guard. It tells the agent what a change did to the
 * page (information after each write and in `look`), answers `inspect`, and
 * ends each turn that changed something with before/after pictures for the
 * person. It never keeps a turn from finishing; the one thing it does at the
 * end is put the last good version back when the page is broken (a page
 * error, the app not on screen, a key control unusable).
 */
export function createCustomizeGuard(input: {
	readonly page: () => SelfCheckPage | null;
	/** The mods folder has changes not yet saved as a version. */
	readonly dirty: () => Promise<boolean>;
	/** A cheap fingerprint of the folder's unsaved changes (git status). */
	readonly status: () => Promise<string>;
	/** The last good version (the folder's newest saved version). */
	readonly lastGood: () => Promise<ModsSnapshot>;
	/** The folder's files as they are now, unsaved changes included. */
	readonly current: () => Files;
	/** Puts the last good version back (drops the unsaved changes). */
	readonly revert: () => Promise<void>;
	/** Shows the person the end of the turn. */
	readonly review: (review: CustomizeReview) => void;
}) {
	const turns = new Map<string, Turn>();
	/** The folder's change (its status) the narrow width was last checked on. */
	let narrowChecked: string | null = null;
	/** The turn `start` last began: `look` and `inspect` carry no turn id of their own. */
	let current: string | null = null;
	const stats = { changedTurns: 0, turnsWithLook: 0, looks: 0, inspects: 0 };
	/** A turn that changed something ends: counted once. */
	const conclude = (turn: Turn) => {
		stats.changedTurns++;
		if (turn.looks > 0) stats.turnsWithLook++;
		stats.looks += turn.looks;
		stats.inspects += turn.inspects;
	};
	const turnOf = (turnId: string) => {
		let turn = turns.get(turnId);
		if (!turn) {
			turn = {
				looks: 0,
				inspects: 0,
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
	/** One piece of work on the page at a time: a check repaints the styles, which must not happen under a look (an agent sends a write and a look together). */
	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const next = last.then(work, work);
		last = next.catch(() => undefined);
		return next;
	};
	/** Wide only unless `narrow`: the narrow width squeezes the visible window, so it is checked once, as the turn ends. */
	const check = async (narrow = false) => {
		const page = input.page();
		if (!page) return null;
		const lastGood = await input.lastGood();
		return inTurn(() => page.check(lastGood, { narrow }));
	};
	/** A screen's pictures, now and (when `before` is given) as it was. */
	const pictures = (
		page: SelfCheckPage,
		screen: LookScreen,
		before: ModsSnapshot | null,
	) =>
		inTurn(async () => {
			const restore = await page.show(screen);
			try {
				const now = await page.capture();
				if (!before) return { now, was: null };
				await page.preview(before);
				try {
					return { now, was: await page.capture() };
				} finally {
					await page.preview(null);
				}
			} finally {
				await restore();
			}
		});
	/** The turn's end for the person: on the screen the change is on. */
	const reviewPictures = async (page: SelfCheckPage, turn: Turn) => {
		const lastGood = await input.lastGood();
		const { screens, visible, canShowBefore } = changesOf(
			input.current(),
			lastGood,
		);
		// Only plugins changed: there is nothing to see.
		if (!visible) return null;
		const [screen = "chat"] = screens;
		// The chat's own picture was taken as the turn began.
		if (screen === "chat")
			return {
				before: turn.before || null,
				after: await inTurn(() => page.capture()),
			};
		const { now, was } = await pictures(
			page,
			screen,
			canShowBefore ? lastGood : null,
		);
		return { before: was, after: now };
	};

	const finish = async (turnId: string): Promise<string | null> => {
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
		turn.settled = true;
		conclude(turn);
		const broken = result.problems.filter((problem) =>
			HARD_BREAKAGE.includes(problem.kind),
		);
		const shown = page
			? await reviewPictures(page, turn).catch(() => null)
			: null;
		const plugins = await input
			.lastGood()
			.then((lastGood) => changesOf(input.current(), lastGood).plugins)
			.catch(() => []);
		if (broken.length) await input.revert();
		input.review({
			turnId,
			outcome: broken.length ? "reverted" : "kept",
			before: shown?.before ?? null,
			after: shown?.after ?? null,
			plugins,
			problems: broken.map((problem) => problem.detail),
		});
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

		/** After a tool call: what the agent's change did to the page, as information for its next step. */
		async afterTool(turnId: string, tool: string): Promise<string | null> {
			if (!CHANGING_TOOLS.has(tool)) return null;
			const turn = turnOf(turnId);
			const status = await input.status().catch(() => "");
			if (status === turn.lastStatus) return null;
			turn.lastStatus = status;
			const result = await check().catch(() => null);
			if (!result) return null;
			// Nothing to say when nothing was found.
			return result.ok ? null : findingsNote(result);
		},

		/**
		 * The agent has finished: always null (it never keeps the turn open).
		 * A turn that changed the app ends with before/after pictures for the
		 * person; when the page is broken the last good version goes back
		 * first and the person is told why.
		 */
		async beforeFinish(turnId: string): Promise<string | null> {
			try {
				return await finish(turnId);
			} finally {
				input.page()?.release?.();
			}
		},

		/** The `look` tool: pictures of standard screens, with and without the pending change. */
		async look(screens: readonly LookScreen[]): Promise<LookResult> {
			const turn = current ? turnOf(current) : null;
			if (turn) {
				turn.looks++;
				// What bash or app_customize leave behind from here on is compared with this.
				turn.lastStatus = await input.status().catch(() => turn.lastStatus);
			}
			const page = input.page();
			if (!page)
				return {
					text: "The app's window is not open, so there is nothing to look at.",
					images: [],
				};
			const lastGood = await input.lastGood();
			const named = screens.filter((screen) => LOOK_SCREENS.includes(screen));
			const wanted = named.length
				? named
				: changesOf(input.current(), lastGood).screens;
			const changed = await input.dirty().catch(() => false);
			const images: LookImage[] = [];
			for (const screen of wanted) {
				const { now, was } = await pictures(
					page,
					screen,
					changed ? lastGood : null,
				);
				if (now)
					images.push({ label: `${screen}, with your change`, base64: now });
				if (was)
					images.push({ label: `${screen}, without your change`, base64: was });
			}
			const result = changed ? await check().catch(() => null) : null;
			return {
				text: [
					`Pictures: ${images.map((image) => image.label).join("; ") || "none (the window could not be captured)"}.`,
					screensNote(wanted),
					changed
						? result
							? result.ok
								? passNote(result)
								: findingsNote(result)
							: ""
						: "No unsaved change: the pictures show the current version.",
				]
					.filter(Boolean)
					.join("\n"),
				images,
			};
		},

		/** The `inspect` tool: what the page has at a point, for a selector, or as the app map. */
		async inspect(request: InspectInput): Promise<string> {
			const page = input.page();
			if (!page)
				return "The app's window is not open, so there is nothing to inspect.";
			if (current) turnOf(current).inspects++;
			try {
				return inspectText(
					await inTurn(() => page.inspect(request, request.screen)),
				);
			} catch (error) {
				return `Could not inspect the page: ${error instanceof Error ? error.message : "no answer"}.`;
			}
		},
	};
}

export type CustomizeGuard = ReturnType<typeof createCustomizeGuard>;
