import type { ComputerListAnswer } from "#/domain/computer-sidebar";

/**
 * One live read of a local-only user's computer's own list (its chats, its
 * projects, the folders a chat may start in), shared by every part of the
 * page that shows it: the sidebar's rows, the Computers lines and the
 * composer's folders read one cached answer.
 */
export const COMPUTER_LIST_KEY = "computer-list";
const REFRESH_MS = 20_000;
/** The pages read of a computer's list at most (100 chats each, newest first). */
const MAX_PAGES = 5;

export function computerListQuery(device: {
	readonly id: string;
	readonly online: boolean;
	readonly remoteReads?: boolean;
}) {
	return {
		queryKey: [COMPUTER_LIST_KEY, device.id],
		queryFn: async (): Promise<ComputerListAnswer> => {
			const { listComputer } = await import(
				"#/features/sessions/web-live-source"
			);
			let answer = await listComputer(device.id, { limit: 100 });
			for (let page = 1; answer.next && page < MAX_PAGES; page++) {
				const more = await listComputer(device.id, {
					limit: 100,
					cursor: answer.next,
				});
				answer = {
					...answer,
					rows: [...answer.rows, ...more.rows],
					...(more.next ? { next: more.next } : { next: undefined }),
				};
			}
			return answer;
		},
		// A computer that is off or does not allow reads is not asked; what was
		// read of it last stays (the rows a person saw do not vanish).
		enabled: device.online && device.remoteReads !== false,
		retry: false,
		staleTime: REFRESH_MS / 2,
		refetchInterval: REFRESH_MS,
	} as const;
}
