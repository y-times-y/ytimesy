import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { computerThreadRows } from "#/domain/computer-sidebar";
import type { ListedComputer } from "#/domain/local-capabilities";
import type { LocalThreadRow } from "#/domain/local-thread-list";
import { noteComputerChat } from "#/features/sessions/session-source";
import { computerListQuery } from "./computer-list-query";

type Devices =
	| {
			readonly enabled: boolean;
			readonly localOnly?: boolean;
			readonly devices: readonly (ListedComputer & {
				readonly remoteReads?: boolean;
			})[];
	  }
	| null
	| undefined;

const NONE: readonly LocalThreadRow[] = [];

/**
 * A local-only user's computers in the browser's sidebar: each computer's
 * chats, read live from it, as the same thread rows the app on it shows
 * (src/domain/computer-sidebar.ts). The page learns which computer holds each
 * listed chat, so a click opens it from there like any other chat. Nothing is
 * asked in the desktop app or for anyone else (`devices` is null then).
 */
export function useComputerSidebar(devices: Devices) {
	const listed = useMemo(
		() =>
			devices?.enabled && devices.localOnly ? (devices.devices ?? []) : [],
		[devices],
	);
	const lists = useQueries({
		queries: listed.map((device) => computerListQuery(device)),
	});
	const signature = lists.map((list) => list.dataUpdatedAt).join(",");
	// biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when a computer's list is read again.
	const rows = useMemo(() => {
		const all = listed.flatMap((device, index) => {
			const answer = lists[index]?.data;
			return answer ? computerThreadRows(device, answer) : [];
		});
		return all.length ? all : NONE;
	}, [listed, signature]);
	// Once per chat and computer: noting again would reset what the page read of the chat since.
	const noted = useRef(new Map<string, string>());
	useEffect(() => {
		for (const row of rows) {
			const deviceId = row.chat.deviceId;
			if (!deviceId || noted.current.get(row.chat.id) === deviceId) continue;
			noted.current.set(row.chat.id, deviceId);
			void noteComputerChat(row.chat.id, deviceId);
		}
	}, [rows]);
	return { rows };
}
