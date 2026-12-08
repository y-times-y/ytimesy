import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { noteComputerChat } from "#/features/sessions/session-source";
import {
	listComputer,
	WebLiveRefused,
} from "#/features/sessions/web-live-source";
import { useComputers } from "../local-devices/use-computers";
import {
	type ComputerEntry,
	type ComputerListState,
	ComputersView,
} from "./computers-view";

/**
 * The web sidebar's "Computers" for a local-only user: the paired computers
 * from the account, and for each one that is online with reads on, its chats
 * read live from it (the server keeps no record of them). Loaded only for such
 * a user, never in the desktop app (it lists its own store).
 */
const REFRESH_MS = 20_000;

export default function ComputersSection({
	selectedChatId,
	onOpen,
}: {
	selectedChatId?: string | undefined;
	onOpen: (chatId: string) => void;
}) {
	const computers = useComputers(true);
	const devices = useMemo(
		() =>
			computers.data?.enabled && computers.data.localOnly
				? computers.data.devices
				: [],
		[computers.data],
	);
	const lists = useQueries({
		queries: devices.map((device) => ({
			queryKey: ["computer-list", device.id],
			queryFn: () => listComputer(device.id, { limit: 50 }),
			enabled: device.online && device.remoteReads,
			retry: false,
			staleTime: REFRESH_MS / 2,
			refetchInterval: REFRESH_MS,
		})),
	});
	const entries: ComputerEntry[] = devices.map((device, index) => {
		const result = lists[index];
		let list: ComputerListState = { status: "idle" };
		if (result?.isError) {
			list = {
				status: "error",
				code:
					result.error instanceof WebLiveRefused
						? result.error.code
						: "unavailable",
			};
		} else if (result?.data) list = { status: "ok", rows: result.data.rows };
		else if (result?.isFetching) list = { status: "loading" };
		return {
			id: device.id,
			name: device.name,
			online: device.online,
			remoteReads: device.remoteReads,
			list,
		};
	});
	return (
		<ComputersView
			computers={entries}
			selectedChatId={selectedChatId}
			onOpen={(chatId, deviceId) => {
				// The page learns which computer holds the chat, then opens it like any other.
				void noteComputerChat(chatId, deviceId).then(() => onOpen(chatId));
			}}
		/>
	);
}
