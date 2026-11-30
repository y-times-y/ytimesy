import { useEffect } from "react";
import { setLocalChatOpen } from "./client";

/**
 * Render this wherever a chat that runs on the user's computer is open (its
 * place is "device"): replay stops and error text is withheld until it
 * closes (client.ts setLocalChatOpen).
 */
export function useLocalChatPrivate(isLocal: boolean) {
	useEffect(() => {
		if (!isLocal) return;
		setLocalChatOpen(true);
		return () => setLocalChatOpen(false);
	}, [isLocal]);
}
