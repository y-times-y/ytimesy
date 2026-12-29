import type { SendStopReason } from "#/domain/analytics";
import { captureAnalytics } from "./client";

const noted = new Set<SendStopReason>();

/**
 * Someone tried to send and could not. Counted once per reason and page load:
 * pressing Enter ten times is one person stopped, not ten.
 */
export function noteSendStopped(reason: SendStopReason) {
	if (noted.has(reason)) return;
	noted.add(reason);
	captureAnalytics("send_stopped", { reason });
}
