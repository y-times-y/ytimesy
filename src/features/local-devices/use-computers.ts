import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef } from "react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import {
	isStalePairing,
	STALE_PAIRING_REASON,
} from "#/domain/local-capabilities";
import { useHydrated } from "../app/first-paint";
import { localDevicesFn } from "./local-devices.fn";

export const DEVICES_KEY = ["local-devices"] as const;

type ComputersView = Awaited<ReturnType<typeof localDevicesFn>>;

/**
 * The user's paired computers with what each offers and whether it is online
 * (docs/local-execution.md), for Settings and the new-chat composer. Read in
 * a browser too: a chat can start on an online computer from any device.
 * Online follows the computer's heartbeat, so it is read again while the
 * composer is open.
 *
 * The server's page never has this list. A chat it reads slowly is taken over
 * late, when another part of the page may have the list already: until then
 * nothing is known here either, or the first draw would differ from the
 * server's and the chat's page would be drawn again.
 */
export function useComputers(enabled = true) {
	const list = useServerFn(localDevicesFn);
	const hydrated = useHydrated();
	return useQuery({
		queryKey: DEVICES_KEY,
		queryFn: () => list(),
		select: (view: ComputersView) => (hydrated ? view : undefined),
		enabled,
		staleTime: 10_000,
		refetchInterval: enabled ? 30_000 : false,
		refetchOnWindowFocus: true,
	});
}

/**
 * Whether this browser's user is on the local-only rollout, read once and then
 * kept fresh only for such a user (the web's Computers section lists their
 * computers' chats live). Nothing polls for anyone else.
 */
export function useLocalOnlyComputers(enabled = true) {
	const list = useServerFn(localDevicesFn);
	return useQuery({
		queryKey: DEVICES_KEY,
		queryFn: () => list(),
		enabled,
		staleTime: 10_000,
		refetchInterval: (query) =>
			query.state.data?.enabled && query.state.data.localOnly ? 30_000 : false,
		refetchOnWindowFocus: true,
	});
}

/**
 * The app thinks it is paired (an identity and a device id in its keychain)
 * but the server's list has no such computer: unpair, once, with the reason
 * Settings shows. The list is read again first, because a list fetched just
 * before pairing would say the same. A computer that is listed, or a list
 * that is not available (local chats off, offline), changes nothing.
 */
export function useUnpairWhenUnknown(
	local: LocalChatsState | null,
	view: Parameters<typeof isStalePairing>[1],
) {
	const queryClient = useQueryClient();
	const list = useServerFn(localDevicesFn);
	const tried = useRef<string | null>(null);
	const deviceId = local?.deviceId ?? null;
	const stale = isStalePairing(local, view);
	useEffect(() => {
		const bridge = desktopBridge()?.local;
		if (!bridge || !stale || !deviceId || tried.current === deviceId) return;
		tried.current = deviceId;
		list()
			.then(async (fresh) => {
				if (!isStalePairing({ paired: true, deviceId }, fresh)) return;
				queryClient.setQueryData(DEVICES_KEY, fresh);
				await bridge.unpair(STALE_PAIRING_REASON);
			})
			.catch(() => undefined);
	}, [stale, deviceId, list, queryClient]);
}
