import { useEffect } from "react";
import { clearChatCache } from "../sessions/chat-cache";
import { authClient } from "./client";

/**
 * The gate without a sign-in form: signed-out visitors see `signedOut`. The
 * workspace page uses this one (its signed-out view is the landing page or
 * the desktop welcome), so the sign-in form's code stays out of its first load;
 * IdentityGate (identity-gate.tsx) adds the form for the pages that show it.
 */
export function IdentityGateCore({
	children,
	initialSignedIn = false,
	signedOut,
	pending = signedOut,
}: {
	children: React.ReactNode;
	initialSignedIn?: boolean;
	/** Shown to signed-out visitors. */
	signedOut: React.ReactNode;
	/** Shown while the session loads and the server did not say signed in; defaults to `signedOut`. */
	pending?: React.ReactNode;
}) {
	const session = authClient.useSession();
	// Signed out (here or in another tab): no chat stays in the browser.
	const signedOutNow = !session.isPending && !session.data && !session.error;
	useEffect(() => {
		if (signedOutNow) void clearChatCache();
	}, [signedOutNow]);
	if (session.isPending) return initialSignedIn ? children : pending;
	if (session.data) return children;
	return signedOut;
}
