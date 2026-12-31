/**
 * The CLI manager in the main process: what is installed (detect.ts), the
 * newest public versions (latest.ts), the update ytimesy may run (update.ts)
 * and the state the page shows. Nothing here goes to the ytimesy server.
 */
import fs from "node:fs";
import path from "node:path";
import {
	CLI_IDS,
	CLI_INFO,
	type CliAutoUpdateView,
	type CliId,
	type CliToolState,
	type CliToolsState,
	type CliUpdateProgress,
	type CliUpdateResult,
	cliToolStatus,
	compareVersions,
	isCliId,
} from "../../../../../src/domain/cli-tools.ts";
import type { AutoUpdateOutcome } from "./auto-update.ts";
import { type DetectedCli, type DetectInput, detectCli } from "./detect.ts";
import type { Latest } from "./latest.ts";
import {
	planAutoUpdate,
	planUpdate,
	runUpdate,
	type UpdatePlan,
} from "./update.ts";

/** How long a detection is reused before the next question looks again. */
const DETECTION_TTL_MS = 30_000;

export type CliToolsManager = {
	/** What is here now; detection answers in at most a few seconds, the registry never waits. */
	status(): Promise<CliToolsState>;
	/** Looks again, and reads the registry again. */
	refresh(): Promise<CliToolsState>;
	/** The one-click update of one tool, after the person agrees. */
	update(id: unknown): Promise<CliUpdateResult>;
	/**
	 * Claude Code updated without a question (auto-update.ts decides when).
	 * `guard` is asked right before the file is replaced; `swapping` is told
	 * while there may be none.
	 */
	updateClaude(
		guard: (repair: string) => Promise<boolean>,
		swapping: (on: boolean) => void,
	): Promise<AutoUpdateOutcome>;
	/** The state changed for another reason (the automatic updates setting). */
	publish(): void;
};

/** The launcher points at the old version's file again, if that is still there. */
function pointAt({ link, target }: { link: string; target: string }) {
	const made = `${link}.ytimesy-${process.pid}`;
	try {
		if (!fs.statSync(target).isFile()) return;
		fs.symlinkSync(target, made);
		fs.renameSync(made, link);
	} catch {
		fs.rmSync(made, { force: true });
	}
}

export function createCliTools(input: {
	readonly env: NodeJS.ProcessEnv;
	readonly home?: string;
	readonly platform?: NodeJS.Platform;
	/** The file the Claude Code route runs (device-claude-code.ts). */
	readonly claudeRouteBinary?: () => string | undefined;
	readonly latest: Latest;
	/** The native question before anything runs. */
	readonly confirm: (question: {
		readonly id: CliId;
		readonly name: string;
		readonly from: string | null;
		readonly to: string | null;
		readonly command: string;
	}) => Promise<boolean>;
	readonly push: (state: CliToolsState) => void;
	readonly progress: (progress: CliUpdateProgress) => void;
	/** After starts are held: a turn that began just before has said so by then. */
	readonly pause?: () => Promise<void>;
	/** Whether Claude Code updates by itself, for the page. */
	readonly autoUpdate?: () => CliAutoUpdateView;
	/** After a successful update (the app looks for Claude Code again). */
	readonly onUpdated?: () => void | Promise<void>;
	readonly detect?: (
		id: CliId,
		input: DetectInput,
	) => Promise<DetectedCli | null>;
	readonly run?: typeof runUpdate;
	readonly now?: () => number;
	readonly usualFolders?: readonly string[];
}): CliToolsManager {
	const now = input.now ?? Date.now;
	const detect = input.detect ?? detectCli;
	const run = input.run ?? runUpdate;
	const detectInput = (): DetectInput => ({
		env: input.env,
		...(input.home ? { home: input.home } : {}),
		...(input.platform ? { platform: input.platform } : {}),
		...(input.usualFolders ? { usualFolders: input.usualFolders } : {}),
		...(input.claudeRouteBinary?.()
			? { claudeRouteBinary: input.claudeRouteBinary() as string }
			: {}),
	});
	let detected: Record<CliId, DetectedCli | null> | undefined;
	let detectedAt = 0;
	let detecting: Promise<Record<CliId, DetectedCli | null>> | undefined;
	let registry: CliToolsState["registry"] = "pending";
	let updating = false;
	let lastPushed = "";

	const look = (force: boolean) => {
		if (!force && detected && now() - detectedAt < DETECTION_TTL_MS)
			return Promise.resolve(detected);
		detecting ??= Promise.all(
			CLI_IDS.map(async (id) => [id, await detect(id, detectInput())] as const),
		)
			.then((entries) => {
				detected = Object.fromEntries(entries) as Record<
					CliId,
					DetectedCli | null
				>;
				detectedAt = now();
				return detected;
			})
			.finally(() => {
				detecting = undefined;
			});
		return detecting;
	};

	const planOf = (found: DetectedCli): UpdatePlan =>
		planUpdate(found, {
			env: input.env,
			...(input.platform ? { platform: input.platform } : {}),
		});

	/** Only the copy the chats run, never another one found behind it. */
	const autoPlanOf = (found: DetectedCli) => {
		const route = input.claudeRouteBinary?.();
		if (route && path.isAbsolute(route) && route !== found.file) return null;
		return planAutoUpdate(found, {
			env: input.env,
			latest: input.latest.known()[found.id] ?? "0.0.0",
			...(input.platform ? { platform: input.platform } : {}),
		});
	};

	const build = (found: Record<CliId, DetectedCli | null>): CliToolsState => {
		const known = input.latest.known();
		return {
			registry,
			checkedAt: detectedAt,
			...(input.autoUpdate ? { autoUpdate: input.autoUpdate() } : {}),
			tools: CLI_IDS.map((id): CliToolState => {
				const copy = found[id];
				if (!copy)
					return {
						id,
						installed: false,
						version: null,
						method: null,
						latest: known[id] ?? null,
						status: "not-installed",
						canUpdate: false,
					};
				const plan = planOf(copy);
				const latest = known[id] ?? null;
				return {
					id,
					installed: true,
					version: copy.version,
					method: copy.method,
					latest,
					status: cliToolStatus(copy.version, latest),
					canUpdate: plan.kind === "run",
					updatesItself: autoPlanOf(copy) !== null,
					...(plan.kind === "run"
						? { command: plan.display }
						: {
								manual: plan.reason,
								...(plan.command ? { manualCommand: plan.command } : {}),
							}),
				};
			}),
		};
	};

	const publish = () => {
		if (!detected) return;
		const state = build(detected);
		const key = JSON.stringify({ ...state, checkedAt: 0 });
		if (key === lastPushed) return;
		lastPushed = key;
		input.push(state);
	};

	const readRegistry = (force: boolean) =>
		input.latest.refresh(force).then((result) => {
			registry = result.registry;
			publish();
		});

	const status = async () => {
		const found = await look(false);
		// The registry is asked in the background: the page gets the answer now
		// and the newest versions arrive as a state change.
		void readRegistry(false);
		const state = build(found);
		lastPushed = JSON.stringify({ ...state, checkedAt: 0 });
		return state;
	};

	const refresh = async () => {
		const found = await look(true);
		await readRegistry(true);
		const state = build(found);
		lastPushed = JSON.stringify({ ...state, checkedAt: 0 });
		return state;
	};

	const update = async (id: unknown): Promise<CliUpdateResult> => {
		if (!isCliId(id))
			return {
				id: "claude",
				ok: false,
				version: null,
				message: "Unknown tool.",
			};
		const info = CLI_INFO[id];
		const fail = (
			message: string,
			version: string | null,
			manualCommand?: string,
		): CliUpdateResult => ({
			id,
			ok: false,
			version,
			message,
			...(manualCommand ? { manualCommand } : {}),
		});
		if (updating)
			return fail("Another update is running. Wait for it to finish.", null);
		const before = (await look(true))[id];
		if (!before)
			return fail(`${info.name} is not installed on this computer.`, null);
		const plan = planOf(before);
		if (plan.kind === "manual")
			return fail(plan.reason, before.version, plan.command);
		updating = true;
		try {
			const known = input.latest.known()[id] ?? null;
			if (
				!(await input.confirm({
					id,
					name: info.name,
					from: before.version,
					to: known,
					command: plan.display,
				}))
			)
				return {
					id,
					ok: false,
					cancelled: true,
					version: before.version,
					message: "Update cancelled.",
				};
			const outcome = await run(plan, {
				env: input.env,
				...(input.platform ? { platform: input.platform } : {}),
				onLine: (line) => input.progress({ id, line }),
			});
			const after = (await look(true))[id];
			const version = after?.version ?? null;
			let result: CliUpdateResult;
			if (!outcome.ok)
				result = fail(
					outcome.permission
						? `${outcome.reason} Run it in a terminal.`
						: (outcome.reason ?? "The update failed."),
					version,
					plan.display,
				);
			else if (!version)
				result = fail(
					"The update finished, but the new version could not be read.",
					null,
					plan.display,
				);
			else {
				const moved =
					before.version !== null &&
					(compareVersions(version, before.version) ?? 0) > 0;
				const latest = input.latest.known()[id] ?? null;
				const current =
					latest !== null && (compareVersions(version, latest) ?? -1) >= 0;
				result =
					moved || current || latest === null
						? {
								id,
								ok: true,
								version,
								message: moved
									? `Updated to ${version}.`
									: `Already ${version}.`,
							}
						: fail(
								`The update ran, but ${info.name} is still ${version}. Run it in a terminal.`,
								version,
								plan.display,
							);
			}
			publish();
			if (result.ok) await input.onUpdated?.();
			return result;
		} finally {
			updating = false;
		}
	};

	const pause =
		input.pause ??
		(() => new Promise<void>((resolve) => setTimeout(resolve, 1_000)));
	const updateClaude: CliToolsManager["updateClaude"] = async (
		guard,
		swapping,
	) => {
		if (updating) return { ok: false, waited: true };
		updating = true;
		let swap = false;
		try {
			const before = (await look(true)).claude;
			const plan =
				before && input.latest.known().claude ? autoPlanOf(before) : null;
			if (!before?.version || !plan) return { ok: false };
			const versionNow = async () => {
				const found = (await look(true)).claude;
				return found?.file === before.file ? found.version : null;
			};
			const step = (one: Extract<UpdatePlan, { kind: "run" }>) =>
				run(one, {
					env: input.env,
					...(input.platform ? { platform: input.platform } : {}),
					onLine: () => undefined,
					outlivesApp: true,
				});
			if (plan.before && !(await step(plan.before)).ok) return { ok: false };
			// New starts wait from here; what began a moment earlier is seen by the guard.
			if (plan.inPlace) {
				swap = true;
				swapping(true);
				await pause();
			}
			if (!(await guard(plan.repair))) return { ok: false, waited: true };
			await step(plan.update);
			let version = await versionNow();
			if (!version && (plan.restore || plan.relink)) {
				if (plan.restore) await step(plan.restore);
				if (plan.relink) pointAt(plan.relink);
				version = await versionNow();
			}
			if (!version) return { ok: false, broken: true };
			if ((compareVersions(version, before.version) ?? 0) <= 0)
				return { ok: false };
			return { ok: true, version };
		} finally {
			if (swap) swapping(false);
			updating = false;
			publish();
		}
	};

	return { status, refresh, update, updateClaude, publish };
}
