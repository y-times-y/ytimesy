import type { ComputerList } from "#/features/sessions/web-live-source";
import { readComputerList, saveComputerList } from "./computer-list-cache";

/** How many rows the Computers section and the composer's folders ask for. */
const FIRST_PAGE = 50;

type ListComputer = (
	deviceId: string,
	args: { limit: number },
) => Promise<ComputerList>;

const liveList: ListComputer = async (deviceId, args) =>
	(await import("#/features/sessions/web-live-source")).listComputer(
		deviceId,
		args,
	);

/**
 * The one read of a computer's chat list that the Computers section and the
 * composer's folders share (one cache entry, the same options): the browser's
 * last known list shows at once and is read again in the background (it is
 * stale from the moment it was saved), and each successful read is kept.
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
		queryKey: ["computer-list", deviceId] as const,
		queryFn: async () => {
			const read = await list(deviceId, { limit: FIRST_PAGE });
			saveComputerList(deviceId, read);
			return read;
		},
		// A computer that is off (or does not allow reads) shows nothing, not its last list.
		initialData: () =>
			options.enabled ? readComputerList(deviceId)?.list : undefined,
		initialDataUpdatedAt: () => readComputerList(deviceId)?.savedAt,
		enabled: options.enabled,
		retry: false,
		staleTime: options.staleTime ?? 10_000,
		...(options.refetchInterval !== undefined
			? { refetchInterval: options.refetchInterval }
			: {}),
	};
}
