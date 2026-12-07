import { useEffect } from "react";
import { holdLocalChatOpen } from "./client";

/**
 * Render this wherever a chat that runs on the user's computer is open (its
 * place is "device"): replay stops and error text is withheld until it
 * closes (client.ts holdLocalChatOpen, counted so a side chat closing leaves Main's hold).
 */
export function useLocalChatPrivate(isLocal: boolean) {
	useEffect(() => {
		if (!isLocal) return;
		return holdLocalChatOpen();
	}, [isLocal]);
}
