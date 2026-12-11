import { Component, type ReactNode } from "react";
import { noteUiAction, reportRendererError } from "./renderer-diagnostics";

/** The card shown in place of a chat view that could not render: one line, one way out. */
export function ChatRecoverCard({ onReload }: { onReload: () => void }) {
	return (
		<section className="route-error" role="alert" data-chat-recover>
			<p>This chat hit a problem.</p>
			<button type="button" className="setup-primary" onClick={onReload}>
				Reload chat
			</button>
		</section>
	);
}

/**
 * The chat view's own error boundary (transcript and composer): a render
 * error there shows a short card instead of taking the whole page down to the
 * app's error screen or leaving an empty pane. The error is reported (class
 * and frames only, renderer-diagnostics.ts). "Reload chat" renders the view
 * again and reads the chat from where it lives; another chat starts clean.
 */
export class ChatErrorBoundary extends Component<
	{
		/** The open chat: another chat starts clean. */
		readonly chatKey: string;
		/** Reads the chat again from where it lives. */
		readonly onReload: () => void;
		readonly children: ReactNode;
	},
	{ readonly failed: boolean }
> {
	override state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	override componentDidUpdate(previous: { readonly chatKey: string }) {
		if (this.state.failed && previous.chatKey !== this.props.chatKey)
			this.setState({ failed: false });
	}

	override componentDidCatch(error: unknown) {
		reportRendererError(error);
	}

	reload = () => {
		noteUiAction("reload-chat");
		this.setState({ failed: false });
		this.props.onReload();
	};

	override render() {
		return this.state.failed ? (
			<ChatRecoverCard onReload={this.reload} />
		) : (
			this.props.children
		);
	}
}
