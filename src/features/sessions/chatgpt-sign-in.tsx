import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { shownError } from "#/lib/shown-error";
import type { CodexDeviceLogin } from "#/server/auth/codex-device-login";
import { pollCodexLogin, startChatgptSignIn } from "./codex-session.fn";
import { startAddChatgptAccountFn } from "./subscription-accounts.fn";

/**
 * Sign in with ChatGPT in place: the button starts a device sign-in, the code
 * shows with a link to enter it, and it polls until approved.
 */
export function ChatgptSignIn({
	label = "Sign in with ChatGPT",
	onConnected,
	showHint = true,
	addAs,
}: {
	/** A name: sign in another ChatGPT account next to the one already connected. */
	addAs?: string;
	label?: string;
	onConnected?: () => void;
	/** False where the caller shows DeviceCodeHint itself (a settings row's text column). */
	showHint?: boolean;
}) {
	const start = useServerFn(startChatgptSignIn);
	const startAnother = useServerFn(startAddChatgptAccountFn);
	const poll = useServerFn(pollCodexLogin);
	const [login, setLogin] = useState<CodexDeviceLogin | null>(null);
	// A phone reloads a tab left for another app: the code waiting there is the server's to show again.
	const [resuming, setResuming] = useState(false);
	useEffect(() => setResuming(codeWaits(addAs)), [addAs]);
	const signIn = useMutation({
		mutationFn: () =>
			addAs ? startAnother({ data: { label: addAs } }) : start({ data: {} }),
		onSuccess: (next) => {
			noteCodeWaits(addAs, next.status === "pending");
			setLogin(next);
		},
	});
	useQuery({
		queryKey: ["chatgpt-sign-in"],
		queryFn: async () => {
			const next = await poll({ data: {} });
			setResuming(false);
			noteCodeWaits(addAs, next.status === "pending");
			setLogin(next);
			if (next.status === "connected") onConnected?.();
			return next;
		},
		enabled: resuming || login?.status === "pending",
		refetchInterval: 3_000,
		refetchIntervalInBackground: true,
		gcTime: 0,
	});
	if (login?.status === "connected")
		return (
			<span className="chatgpt-sign-in-done">
				<Check size={14} strokeWidth={2.6} />
				Connected
			</span>
		);
	return (
		<div className="chatgpt-sign-in">
			{login?.status === "pending" ? (
				<span className="chatgpt-sign-in-code">
					<code>{login.userCode}</code>
					<a href={login.verificationUrl} target="_blank" rel="noreferrer">
						Enter it at ChatGPT
						<ArrowUpRight size={13} />
					</a>
				</span>
			) : (
				<button
					type="button"
					className="chatgpt-sign-in-button"
					disabled={signIn.isPending}
					onClick={() => signIn.mutate()}
				>
					{signIn.isPending ? "Starting…" : label}
				</button>
			)}
			{showHint ? <DeviceCodeHint /> : null}
			{login?.status === "failed" ? (
				<small role="alert">{login.message}</small>
			) : signIn.error ? (
				<small role="alert">{shownError(signIn.error)}</small>
			) : null}
		</div>
	);
}

/** This tab showed a code that was not used yet, for this account's button. */
const CODE_WAITS = "ytimesy.chatgpt-code-waits";
function codeWaits(addAs: string | undefined) {
	try {
		return window.sessionStorage.getItem(CODE_WAITS) === (addAs ?? "");
	} catch {
		return false;
	}
}
function noteCodeWaits(addAs: string | undefined, waits: boolean) {
	try {
		if (waits) window.sessionStorage.setItem(CODE_WAITS, addAs ?? "");
		else window.sessionStorage.removeItem(CODE_WAITS);
	} catch {
		// Without storage a reload shows the button again, which returns the same code.
	}
}

/**
 * ChatGPT refuses the code until device code sign-in is on for the account
 * (Settings > Security). On a workspace, an admin turns it on instead.
 */
export function DeviceCodeHint() {
	return (
		<p
			className="chatgpt-sign-in-hint"
			title="On a ChatGPT Business or Enterprise workspace, an admin turns this on in the workspace permissions."
		>
			<strong>Turn on device code sign-in</strong> in{" "}
			<a
				href="https://chatgpt.com/#settings/Security"
				target="_blank"
				rel="noreferrer"
			>
				ChatGPT Settings → Security
			</a>
			, if you haven't already.
		</p>
	);
}
