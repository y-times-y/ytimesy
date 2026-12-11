import type { ComponentProps } from "react";
import { ChatErrorBoundary } from "#/features/app/chat-error-boundary";
import { SessionLauncher } from "./session-launcher";

/**
 * The open chat's view (transcript and composer) inside its own error
 * boundary: a render error there shows "This chat hit a problem. Reload chat"
 * in the chat's place, with the rest of the page (the sidebar, the panes)
 * still working.
 */
export function GuardedSessionLauncher({
	chatKey,
	onReloadChat,
	...launcher
}: ComponentProps<typeof SessionLauncher> & {
	readonly chatKey: string;
	readonly onReloadChat: () => void;
}) {
	return (
		<ChatErrorBoundary chatKey={chatKey} onReload={onReloadChat}>
			<SessionLauncher {...launcher} />
		</ChatErrorBoundary>
	);
}
