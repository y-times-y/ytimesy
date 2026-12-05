import type { DesktopBridge } from "./desktop-bridge";

/**
 * Whether local storage (local-first chats) is active for this person on this
 * computer. Importing a coding agent's session is allowed only then: the
 * imported history is written to the computer's own store and never to the
 * ytimesy server. The desktop app exposes `chats` only when the store is on,
 * so the page asks the bridge; the one seam to swap when the rollout allowlist
 * (not the dev flag) decides.
 */
export function localFirstActive(
	bridge: Pick<DesktopBridge, "chats"> | null | undefined,
) {
	return Boolean(bridge?.chats);
}

export const LOCAL_STORAGE_OFF_LINE =
	"Turn on local storage to continue sessions here.";
export const LOCAL_STORAGE_OFF_WHY =
	"A session's history is saved only on this computer, never on ytimesy's servers. That needs local storage.";
