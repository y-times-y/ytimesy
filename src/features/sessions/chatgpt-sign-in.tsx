import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { shownError } from "#/lib/shown-error";
import type { CodexDeviceLogin } from "#/server/auth/codex-device-login";
import { visitorSystem } from "../landing/visitor-system";
import { pollCodexLogin, startChatgptSignIn } from "./codex-session.fn";
import { startAddChatgptAccountFn } from "./subscription-accounts.fn";

/**
 * Sign in with ChatGPT in place: the button starts a device sign-in, its two
 * steps show (turn it on at ChatGPT, enter the code), and it polls until
 * approved.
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
		mutationFn: (fresh: boolean) =>
			addAs
				? startAnother({ data: { label: addAs, fresh } })
				: start({ data: { fresh } }),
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
				<ChatgptSignInSteps
					userCode={login.userCode}
					verificationUrl={login.verificationUrl}
					onPhone={onPhone()}
					renewing={signIn.isPending}
					onNewCode={() => signIn.mutate(true)}
				/>
			) : (
				<button
					type="button"
					className="chatgpt-sign-in-button"
					disabled={signIn.isPending}
					onClick={() => signIn.mutate(false)}
				>
					{signIn.isPending ? "Starting…" : label}
				</button>
			)}
			{showHint && login?.status !== "pending" ? <DeviceCodeHint /> : null}
			{login?.status === "failed" ? (
				<small role="alert">{login.message}</small>
			) : signIn.error ? (
				<small role="alert">{shownError(signIn.error)}</small>
			) : null}
		</div>
	);
}

/** Only read once a code shows, which never happens on the server. */
function onPhone() {
	const system = visitorSystem(navigator.userAgent, navigator.maxTouchPoints);
	return system === "android" || system === "ios";
}

const SECURITY_SETTINGS = "https://chatgpt.com/#settings/Security";
const COPIED_MS = 2_000;

/** What to do at ChatGPT while the code waits, in order. */
export function ChatgptSignInSteps({
	userCode,
	verificationUrl,
	onPhone,
	renewing,
	onNewCode,
}: {
	userCode: string;
	verificationUrl: string;
	onPhone: boolean;
	renewing: boolean;
	onNewCode: () => void;
}) {
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const copy = () => {
		navigator.clipboard.writeText(userCode).then(
			() => {
				setCopied(true);
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setCopied(false), COPIED_MS);
			},
			() => toast.error("Couldn't copy to the clipboard."),
		);
	};
	return (
		<div className="chatgpt-sign-in-steps">
			<ol>
				<li>
					<span title="On a ChatGPT Business or Enterprise workspace, an admin turns this on in the workspace permissions.">
						Turn on <b>device code sign-in</b> in ChatGPT, under Settings →
						Security and login.
					</span>
					<a href={SECURITY_SETTINGS} target="_blank" rel="noreferrer">
						Open settings
						<ArrowUpRight size={13} />
					</a>
				</li>
				<li>
					<span>Enter this code at ChatGPT. It works for 15 minutes.</span>
					<span className="chatgpt-sign-in-code">
						<code>{userCode}</code>
						<button type="button" onClick={copy} aria-label="Copy code">
							{copied ? <Check size={14} /> : <Copy size={14} />}
							{copied ? "Copied" : "Copy"}
						</button>
					</span>
					<a href={verificationUrl} target="_blank" rel="noreferrer">
						Enter code
						<ArrowUpRight size={13} />
					</a>
				</li>
			</ol>
			{/* Android hands both links to the ChatGPT app when it is installed. */}
			{onPhone ? (
				<p>
					ChatGPT app opened instead? Hold the link and choose “Open in new
					tab”.
				</p>
			) : null}
			<p>
				Code not accepted?{" "}
				<button type="button" disabled={renewing} onClick={onNewCode}>
					{renewing ? "Getting a new code…" : "Get a new code"}
				</button>
			</p>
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
 * (Settings > Security and login). On a workspace, an admin turns it on instead.
 */
export function DeviceCodeHint() {
	return (
		<p
			className="chatgpt-sign-in-hint"
			title="On a ChatGPT Business or Enterprise workspace, an admin turns this on in the workspace permissions."
		>
			<strong>Turn on device code sign-in</strong> in{" "}
			<a href={SECURITY_SETTINGS} target="_blank" rel="noreferrer">
				ChatGPT Settings → Security and login
			</a>
			, if you haven't already.
		</p>
	);
}
