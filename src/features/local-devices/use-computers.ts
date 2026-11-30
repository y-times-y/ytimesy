import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { localDevicesFn } from "./local-devices.fn";

export const DEVICES_KEY = ["local-devices"] as const;

/**
 * The user's paired computers with what each offers and whether it is online
 * (docs/local-execution.md), for Settings and the new-chat composer. Read in
 * a browser too: a chat can start on an online computer from any device.
 * Online follows the computer's heartbeat, so it is read again while the
 * composer is open.
 */
export function useComputers(enabled = true) {
	const list = useServerFn(localDevicesFn);
	return useQuery({
		queryKey: DEVICES_KEY,
		queryFn: () => list(),
		enabled,
		staleTime: 10_000,
		refetchInterval: enabled ? 30_000 : false,
		refetchOnWindowFocus: true,
	});
}
