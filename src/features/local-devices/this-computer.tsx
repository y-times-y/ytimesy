import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import {
	autoPairAction,
	computerKeyBoundThisRun,
	markComputerKeyBound,
	runAutoPair,
	shouldBindComputerKey,
} from "#/domain/auto-pair";
import { desktopBridge } from "#/domain/desktop-bridge";
import { authClient } from "../auth/client";
import { defaultComputerName } from "./computer-name";
import { pairLocalDeviceFn, renewLocalDeviceFn } from "./local-devices.fn";
import {
	DEVICES_KEY,
	useComputers,
	useUnpairWhenUnknown,
} from "./use-computers";
import { useLocalChats } from "./use-local-chats";

/** A failed attempt (offline, a server error) is tried again after this long. */
const RETRY_MS = 60_000;

/**
 * In the desktop app, this computer is always paired (docs/local-execution.md,
 * "Automatic pairing"): once the person is signed in and local chats are on
 * for the account, it pairs by itself, silently, on first run, after an
 * expired identity and for a different account, and renews its identity while
 * the app runs. Only the person's own choice (Turn off, or a removed
 * computer) keeps it unpaired. Renders nothing: it only runs, after mount, so
 * the first paint never depends on it.
 */
export function ThisComputer() {
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const local = useLocalChats();
	const computers = useComputers(Boolean(userId) && local !== null);
	const queryClient = useQueryClient();
	const pairNew = useServerFn(pairLocalDeviceFn);
	const renew = useServerFn(renewLocalDeviceFn);
	// A pairing the server does not know (a different account, a reset
	// database) is dropped first; the step below then pairs it again.
	useUnpairWhenUnknown(local, computers.data);
	const [retry, setRetry] = useState(0);
	const busy = useRef(false);
	const failedAt = useRef(0);
	const enabled = computers.data?.enabled;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `retry` only re-runs the step after a failed attempt.
	useEffect(() => {
		const bridge = desktopBridge();
		const localBridge = bridge?.local;
		if (!bridge || !localBridge || !userId || busy.current) return;
		// A failed attempt waits its turn; state changes do not hammer the server.
		if (Date.now() - failedAt.current < RETRY_MS - 1_000) return;
		const action = autoPairAction({
			local,
			serverEnabled: enabled,
			now: Date.now(),
		});
		if (action.kind === "none") return;
		busy.current = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		void runAutoPair(action, {
			renew: (deviceId) =>
				renew({
					data: {
						deviceId,
						...(local?.computerKey ? { computerKey: local.computerKey } : {}),
					},
				}),
			pairNew: () =>
				pairNew({
					data: {
						name: defaultComputerName(bridge.platform),
						platform: bridge.platform,
						version: bridge.appVersion,
						// The same install pairing again is the same computer.
						...(local?.computerKey ? { computerKey: local.computerKey } : {}),
					},
				}),
			pair: (pairing) => localBridge.pair(pairing),
			turnOff: (reason) =>
				localBridge.turnOff
					? localBridge.turnOff(reason)
					: localBridge.unpair(reason),
		}).then((outcome) => {
			busy.current = false;
			if (outcome === "failed") {
				failedAt.current = Date.now();
				timer = setTimeout(() => setRetry((n) => n + 1), RETRY_MS);
			} else void queryClient.invalidateQueries({ queryKey: DEVICES_KEY });
		});
		return () => clearTimeout(timer);
	}, [local, enabled, userId, retry, renew, pairNew, queryClient]);
	// A computer paired before the install key existed tells the server its key
	// once per run (a renewal carries it), so a later lost identity pairs it as
	// the same computer. Quiet: a failure changes nothing.
	const boundKey = useRef(false);
	useEffect(() => {
		const localBridge = desktopBridge()?.local;
		// Once per run of the window: a reload of the page does not bind again
		// (a bind re-pairs, which restarts the runner and cuts live requests).
		let kept: Storage | null = null;
		try {
			kept = window.sessionStorage;
		} catch {
			kept = null;
		}
		const bound =
			boundKey.current ||
			Boolean(
				kept &&
					local?.deviceId &&
					computerKeyBoundThisRun(kept, local.deviceId),
			);
		const bind = shouldBindComputerKey(local, bound);
		if (!localBridge || !userId || enabled !== true || !bind) return;
		boundKey.current = true;
		if (kept) markComputerKeyBound(kept, bind.deviceId);
		void renew({ data: bind })
			.then((pairing) => localBridge.pair(pairing))
			.catch(() => undefined);
	}, [local, enabled, userId, renew]);
	return null;
}
