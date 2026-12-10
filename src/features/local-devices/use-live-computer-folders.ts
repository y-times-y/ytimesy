import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { ListedComputer } from "#/domain/local-capabilities";
import { noteLiveComputers } from "#/features/sessions/session-source";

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

/**
 * The folders a browser's composer offers on a local-only user's computers.
 * The server keeps no folder of a computer, so each online computer with reads
 * on is asked for its own list (the same live list the Computers section
 * shows, one cached read for both): display names and opaque ids, never a
 * path. Nothing is asked in the desktop app or for anyone else.
 */
export function useLiveComputerFolders(data: Devices) {
	const live =
		data?.enabled === true && data.localOnly === true && !desktopBridge();
	const devices = useMemo(
		() => (live ? (data?.devices ?? []) : []),
		[live, data],
	);
	useEffect(() => {
		noteLiveComputers(live ? devices.map((device) => device.id) : []);
	}, [live, devices]);
	const lists = useQueries({
		queries: devices.map((device) => ({
			queryKey: ["computer-list", device.id],
			queryFn: async () =>
				(await import("#/features/sessions/web-live-source")).listComputer(
					device.id,
					{ limit: 50 },
				),
			enabled: device.online && device.remoteReads !== false,
			retry: false,
			staleTime: 10_000,
		})),
	});
	const signature = lists
		.map((list) =>
			(list.data?.folders ?? []).map((folder) => folder.id).join(","),
		)
		.join("|");
	// biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when a computer's folders change.
	return useMemo(() => {
		const folders = new Map<string, readonly { id: string; name: string }[]>();
		devices.forEach((device, index) => {
			const found = lists[index]?.data?.folders;
			if (found) folders.set(device.id, found);
		});
		return folders;
	}, [devices, signature]);
}
