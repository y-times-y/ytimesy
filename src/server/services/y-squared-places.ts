import {
	defaultComputerFolder,
	defaultComputerModel,
} from "#/domain/y-squared-local";
import {
	lastLocalModel,
	newestOnlineComputer,
	type ProjectComputer,
	projectComputers,
	projectRepositoryNames,
} from "../adapters/local-devices";
import {
	ensureComputerYSquaredChat,
	ensureYSquaredChat,
	projectHasCloudThread,
	projectYMode,
} from "../adapters/y-mode";

/**
 * Which Y²s a project's sidebar lists, and making the ones that are missing
 * (docs/local-execution.md, "Y² and local chats"). A project has a cloud Y²
 * and one Y² per computer that runs threads of it; they never move.
 *
 * - Desktop app with a computer paired: that computer's Y² exists from the
 *   start and is first; the cloud Y² is listed once the project has a cloud
 *   thread. With no computer paired: only the cloud Y², as on the web.
 * - Web: the cloud Y² first, as before; a computer's Y² is listed only while
 *   the project has a thread on that computer.
 */
export type YSquaredSet = {
	/** The Y² chats to list, in order. */
	readonly ids: readonly string[];
	readonly cloudId: string | null;
	/** The computers' Y²s (the cloud one is not in this list). */
	readonly computers: readonly { id: string; deviceId: string }[];
};

type Deps = {
	readonly mode: typeof projectYMode;
	readonly ensureCloud: typeof ensureYSquaredChat;
	readonly ensureComputer: typeof ensureComputerYSquaredChat;
	readonly hasCloudThread: typeof projectHasCloudThread;
	readonly threadComputers: typeof projectComputers;
	readonly desktopComputer: typeof newestOnlineComputer;
	readonly lastModel: typeof lastLocalModel;
	readonly repositories: typeof projectRepositoryNames;
};

const liveDeps: Deps = {
	mode: (...args) => projectYMode(...args),
	ensureCloud: (...args) => ensureYSquaredChat(...args),
	ensureComputer: (...args) => ensureComputerYSquaredChat(...args),
	hasCloudThread: (...args) => projectHasCloudThread(...args),
	threadComputers: (...args) => projectComputers(...args),
	desktopComputer: (...args) => newestOnlineComputer(...args),
	lastModel: (...args) => lastLocalModel(...args),
	repositories: (...args) => projectRepositoryNames(...args),
};

export async function projectYSquaredSet(
	userId: string,
	projectId: string,
	context: {
		readonly desktop: boolean;
		readonly now?: number;
		/**
		 * The user's local work stays on their computers (local-only mode): the
		 * computer's Y² is the app's own chat of its store, so the server makes
		 * no row for it (one it already holds is still listed).
		 */
		readonly localOnly?: boolean;
	},
	deps: Deps = liveDeps,
): Promise<YSquaredSet> {
	// Read together: each is a round trip, and nearly every project needs all three.
	const [mode, withThreads, here] = await Promise.all([
		deps.mode(userId, projectId),
		deps.threadComputers(userId, projectId),
		context.desktop
			? deps.desktopComputer(userId, context.now).catch(() => null)
			: null,
	]);
	if (!mode?.enabled) return { ids: [], cloudId: null, computers: [] };
	const cloudId =
		mode.ySquaredId ??
		(await deps.ensureCloud(userId, projectId).catch(() => null));
	const targets = new Map<string, ProjectComputer>(
		withThreads.map((computer) => [computer.deviceId, computer]),
	);
	if (here && !targets.has(here.deviceId))
		targets.set(here.deviceId, { ...here, folder: null });
	const existing = new Map(
		mode.computers.map((computer) => [computer.deviceId, computer.id]),
	);
	const repositories = targets.size
		? await deps.repositories(userId, projectId)
		: [];
	const computers: { id: string; deviceId: string }[] = [];
	// A computer's Y² is listed for a computer the project has a thread on, and
	// for the one this app runs on. Others (made earlier) stay out of the list.
	for (const target of targets.values()) {
		let id = existing.get(target.deviceId) ?? null;
		if (!id) {
			const folder = defaultComputerFolder(target.capabilities, {
				threadFolder: target.folder,
				repositories,
			});
			const model = defaultComputerModel(
				target.capabilities,
				folder ? await deps.lastModel(userId, target.deviceId) : null,
			);
			if (folder && model && !context.localOnly)
				id = await deps
					.ensureComputer({
						userId,
						projectId,
						deviceId: target.deviceId,
						folder,
						modelId: model,
					})
					.catch(() => null);
		}
		if (id) computers.push({ id, deviceId: target.deviceId });
	}
	const mine = here
		? computers.find((computer) => computer.deviceId === here.deviceId)
		: undefined;
	// On the desktop with its computer, that Y² leads and the cloud one waits
	// for a cloud thread.
	const cloudListed =
		!!cloudId &&
		(!mine || (await deps.hasCloudThread(userId, projectId).catch(() => true)));
	const cloud = cloudListed && cloudId ? [cloudId] : [];
	const ids = mine
		? [
				mine.id,
				...cloud,
				...computers.filter((c) => c !== mine).map((c) => c.id),
			]
		: [...cloud, ...computers.map((c) => c.id)];
	return { ids, cloudId, computers };
}
