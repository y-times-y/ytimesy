import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { chatIdInAddress } from "#/domain/chat-address";
import { computerChatForAddress } from "#/domain/computer-chat-address";
import { noteComputerChat } from "#/features/sessions/session-source";
import { WebLiveRefused } from "#/features/sessions/web-live-source";
import { computerListQuery } from "../local-devices/computer-list-query";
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
		// The last known list shows at once (this browser's copy); the computer is read again behind it.
		queries: devices.map((device) =>
			computerListQuery(device.id, {
				enabled: device.online && device.remoteReads,
				refetchInterval: REFRESH_MS,
			}),
		),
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
	// A page loaded (or reloaded) on a computer chat's address: the server cannot
	// name that chat, so it opened its own latest one. Once the computer's list
	// holds the chat the address names, open it from there (once per address).
	const loadAddress = useRef(
		typeof window === "undefined" ? null : chatIdInAddress(window.location),
	);
	const openedFromAddress = useRef<string | null>(null);
	useEffect(() => {
		const current = chatIdInAddress(window.location);
		// Only the address the page loaded with: a chat the person opened since
		// has moved the address, and is theirs to keep.
		if (current !== loadAddress.current) return;
		const wanted = computerChatForAddress({
			addressChatId: current,
			openChatId: selectedChatId,
			computers: entries,
		});
		if (!wanted || openedFromAddress.current === wanted.chatId) return;
		openedFromAddress.current = wanted.chatId;
		void noteComputerChat(wanted.chatId, wanted.deviceId).then(() =>
			onOpen(wanted.chatId),
		);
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
