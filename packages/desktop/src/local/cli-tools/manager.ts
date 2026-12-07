/**
 * The CLI manager in the main process: what is installed (detect.ts), the
 * newest public versions (latest.ts), the update ytimesy may run (update.ts)
 * and the state the page shows. Nothing here goes to the ytimesy server.
 */
import {
	CLI_IDS,
	CLI_INFO,
	type CliId,
	type CliToolState,
	type CliToolsState,
	type CliUpdateProgress,
	type CliUpdateResult,
	cliToolStatus,
	compareVersions,
	isCliId,
} from "../../../../../src/domain/cli-tools.ts";
import { type DetectedCli, type DetectInput, detectCli } from "./detect.ts";
import type { Latest } from "./latest.ts";
import { planUpdate, runUpdate, type UpdatePlan } from "./update.ts";

/** How long a detection is reused before the next question looks again. */
const DETECTION_TTL_MS = 30_000;

export type CliToolsManager = {
	/** What is here now; detection answers in at most a few seconds, the registry never waits. */
	status(): Promise<CliToolsState>;
	/** Looks again, and reads the registry again. */
	refresh(): Promise<CliToolsState>;
	/** The one-click update of one tool, after the person agrees. */
	update(id: unknown): Promise<CliUpdateResult>;
};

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

	const build = (found: Record<CliId, DetectedCli | null>): CliToolsState => {
		const known = input.latest.known();
		return {
			registry,
			checkedAt: detectedAt,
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

	return { status, refresh, update };
}
