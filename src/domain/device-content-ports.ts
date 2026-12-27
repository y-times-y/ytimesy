import type { BoxPortOp } from "./turn-box-protocol";

/**
 * Ports that would store a chat's content on the server (local-first phase 3,
 * design section 3.4): for a chat whose content stays on its computer the edge
 * serves none of them. Helpers, peers, memory, project reports, the tool
 * journal, canvases and derived values of such a chat are the computer's own.
 * The memory mode answers "off" (null), so a turn simply runs without it.
 */
export const DEVICE_CONTENT_PORTS: ReadonlySet<BoxPortOp> = new Set<BoxPortOp>([
	"archiveContext",
	"cloudProjectReport",
	"saveTaskResult",
	"enqueueTaskEvent",
	"releaseHeldTaskEvents",
	"memory",
	"commandReceipt",
	"canvasRevision",
	"ownModel",
	"peerThread",
	"peerSend",
	"wakes",
	"peerInboxRead",
	"peerInboxAccept",
	"helperStep",
	"helperMemory",
	"sessionDerivedValue",
	"saveSessionDerivedValue",
	"conversationPointCodeRef",
	"savePreparedCheckoutDirectory",
	"verificationBaseline",
	"ySquared",
	"subagent",
]);

/**
 * Of those, the ports a turn calls as a matter of course (its first reads and
 * its bookkeeping writes): answered "nothing" (null) and stored nowhere, so the
 * turn goes on. Every other content port is not served (501).
 */
export const DEVICE_DISCARDED_PORTS: ReadonlySet<BoxPortOp> =
	new Set<BoxPortOp>([
		"verificationBaseline",
		"sessionDerivedValue",
		"saveSessionDerivedValue",
		"savePreparedCheckoutDirectory",
		"conversationPointCodeRef",
		// The canvas tool reads the saved revision as `?? 0` and also numbers from the chat's own items, which are on the computer.
		"canvasRevision",
		"archiveContext",
		"cloudProjectReport",
		"saveTaskResult",
		"enqueueTaskEvent",
		"releaseHeldTaskEvents",
	]);

/** What the edge answers for a content port of a chat whose content stays on its computer. */
export function deviceContentPortAnswer(
	op: BoxPortOp,
	args: unknown,
): { served: true; result: null | [] } | { served: false } {
	// A chat on its computer has no peer inbox on the server: always empty.
	if (op === "peerInboxRead") return { served: true, result: [] };
	return DEVICE_DISCARDED_PORTS.has(op) ||
		(op === "memory" && (args as { op?: string } | null)?.op === "init")
		? { served: true, result: null }
		: { served: false };
}
