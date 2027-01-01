import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight, LogIn } from "lucide-react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { shownError } from "#/lib/shown-error";

export type GrokSignInState = NonNullable<LocalChatsState["grokSignIn"]>;

/** Starts Grok's sign-in in the desktop app; its state then arrives by itself. */
export function useGrokSignIn() {
	return useMutation({
		mutationFn: async () => {
			await desktopBridge()?.local?.grokSignIn?.();
		},
	});
}

/** The code to approve at xAI, and the page where that is done. */
export function GrokSignInCode({
	signIn,
}: {
	signIn: Extract<GrokSignInState, { status: "pending" }>;
}) {
	return (
		<span className="chatgpt-sign-in-code" data-kind="grok-code">
			<code>{signIn.userCode}</code>
			<a href={signIn.verificationUrl} target="_blank" rel="noreferrer">
				Approve at xAI
				<ArrowUpRight size={13} aria-hidden="true" />
			</a>
		</span>
	);
}

/** In the model list, over the Grok models that wait for a sign-in on this computer. */
export function GrokPickerSignIn({ signIn }: { signIn: GrokSignInState }) {
	const start = useGrokSignIn();
	if (signIn.status === "pending")
		return (
			<div className="model-picker-sign-in">
				<GrokSignInCode signIn={signIn} />
			</div>
		);
	const problem =
		signIn.status === "failed"
			? signIn.message
			: start.error
				? shownError(start.error)
				: null;
	return (
		<>
			<button
				type="button"
				className="model-picker-addkey"
				disabled={start.isPending}
				title="Uses your SuperGrok or X subscription for chats on this computer"
				onClick={() => start.mutate()}
			>
				<LogIn size={14} aria-hidden="true" />
				<span>{start.isPending ? "Starting…" : "Sign in with Grok"}</span>
			</button>
			{problem && !start.isPending ? (
				<p className="model-picker-status" role="alert">
					{problem}
				</p>
			) : null}
		</>
	);
}
