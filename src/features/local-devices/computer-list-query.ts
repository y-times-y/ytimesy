import type { ComputerListAnswer } from "#/domain/computer-sidebar";
import { readComputerList, saveComputerList } from "./computer-list-cache";

/**
 * One live read of a local-only user's computer's own list (its chats, its
 * projects, the folders a chat may start in), shared by every part of the
 * page that shows it: the sidebar's rows, the Computers lines and the
 * composer's folders read one cached answer (one key, one query function).
 */
export const COMPUTER_LIST_KEY = "computer-list";
/** How often a shown list is read again. */
export const COMPUTER_LIST_REFRESH_MS = 20_000;
/** Rows asked for per page of a computer's list (newest first). */
const PAGE_ROWS = 100;
/** The pages read of a computer's list at most. */
const MAX_PAGES = 5;

type ListComputer = (
	deviceId: string,
	args: { limit: number; cursor?: string },
) => Promise<ComputerListAnswer>;

const liveList: ListComputer = async (deviceId, args) =>
	(await import("#/features/sessions/web-live-source")).listComputer(
		deviceId,
		args,
	);

/**
 * Reads every page of the list up to MAX_PAGES (the sidebar lists them all,
 * the count says "N+" when the list goes on); the browser's last known list
 * shows at once and is read again in the background (it is stale from the
 * moment it was saved), and each successful read is kept.
 */
export function computerListQuery(
	deviceId: string,
	options: {
		readonly enabled: boolean;
		readonly refetchInterval?: number | false;
		/** How long a read counts as fresh for this reader (a mount reads again only after it). */
		readonly staleTime?: number;
		readonly list?: ListComputer;
	},
) {
	const list = options.list ?? liveList;
	return {
		queryKey: [COMPUTER_LIST_KEY, deviceId] as const,
		queryFn: async (): Promise<ComputerListAnswer> => {
			let answer = await list(deviceId, { limit: PAGE_ROWS });
			for (let page = 1; answer.next && page < MAX_PAGES; page++) {
				const more = await list(deviceId, {
					limit: PAGE_ROWS,
					cursor: answer.next,
				});
				answer = {
					...answer,
					rows: [...answer.rows, ...more.rows],
					next: more.next,
				};
			}
			saveComputerList(deviceId, answer);
			return answer;
		},
		// A computer that is off (or does not allow reads) shows nothing, not its last list.
		initialData: (): ComputerListAnswer | undefined =>
			options.enabled ? readComputerList(deviceId)?.list : undefined,
		// Stale from the moment it was saved: a reload reads the computer at once
		// (dated by its save, a list kept seconds before counted as fresh, and a
		// chat running there showed the saved state for up to a refresh).
		initialDataUpdatedAt: 0,
		enabled: options.enabled,
		retry: false,
		staleTime: options.staleTime ?? 10_000,
		...(options.refetchInterval !== undefined
			? { refetchInterval: options.refetchInterval }
			: {}),
	};
}
