import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { chatIdInAddress } from "#/domain/chat-address";
import { computerChatForAddress } from "#/domain/computer-chat-address";
import { noteComputerChat } from "#/features/sessions/session-source";
import { WebLiveRefused } from "#/features/sessions/web-live-source";
import {
	COMPUTER_LIST_REFRESH_MS,
	computerListQuery,
} from "../local-devices/computer-list-query";
import { useComputers } from "../local-devices/use-computers";
import {
	type ComputerEntry,
	type ComputerListState,
	ComputersView,
} from "./computers-view";

/**
 * The web sidebar's "Computers" for a local-only user: the paired computers
 * from the account, each with one line on how it is. Their chats are read live
 * from each one (the server keeps no record of them) and listed as thread rows
 * (use-computer-sidebar.ts, the same cached read). Loaded only for such a
 * user, never in the desktop app (it lists its own store).
 */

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
				enabled: device.online && device.remoteReads !== false,
				refetchInterval: COMPUTER_LIST_REFRESH_MS,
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
		} else if (result?.data)
			list = {
				status: "ok",
				rows: result.data.rows,
				...(result.data.next ? { more: true } : {}),
			};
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
	// The chat open when the page loaded (the server's own latest): any other
	// since is an open the person (or the page's own address opener) made.
	const openAtLoad = useRef(selectedChatId);
	const openedSinceLoad = useRef(false);
	if (selectedChatId !== openAtLoad.current) openedSinceLoad.current = true;
	useEffect(() => {
		const current = chatIdInAddress(window.location);
		// Only the address the page loaded with: a chat the person opened since
		// has moved the address, and is theirs to keep.
		if (current !== loadAddress.current) return;
		const wanted = computerChatForAddress({
			addressChatId: current,
			openChatId: selectedChatId,
			openedSinceLoad: openedSinceLoad.current,
			computers: entries,
		});
		if (!wanted || openedFromAddress.current === wanted.chatId) return;
		openedFromAddress.current = wanted.chatId;
		void noteComputerChat(wanted.chatId, wanted.deviceId).then(() =>
			onOpen(wanted.chatId),
		);
	});
	return <ComputersView computers={entries} />;
}
