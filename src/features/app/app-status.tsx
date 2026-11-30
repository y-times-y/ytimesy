import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Wordmark } from "#/components/brand/wordmark";
import { BUILD_ID } from "#/lib/build-id";
import { OnboardingShell } from "../auth/onboarding-shell";
import { NotFoundPage } from "../landing/landing-page";
import { isStaleBuildError, reloadForStaleBuild } from "./new-build-reload";

function AppStatus({
	title,
	detail,
	children,
}: {
	title: string;
	detail: string;
	children?: ReactNode;
}) {
	return (
		<OnboardingShell>
			<section className="onboarding-card">
				<a href="/" className="brand" aria-label="Y times Y home">
					<Wordmark />
				</a>
				<h1>{title}</h1>
				<p>{detail}</p>
				{children}
			</section>
		</OnboardingShell>
	);
}

export function AppNotFound() {
	return <NotFoundPage />;
}

/**
 * An old tab on a newer deploy reloads onto it once (never in a loop); until
 * the reload happens, and if the guard refuses it, `reloading` says which copy
 * to show. Not a side effect of rendering.
 */
function useStaleBuildRecovery(error: unknown) {
	const stale = isStaleBuildError(error);
	const [reloading, setReloading] = useState(stale);
	useEffect(() => {
		if (stale) setReloading(reloadForStaleBuild());
	}, [stale]);
	return { stale, reloading: stale && reloading };
}

/** The class of an error for the digest: never its message or page data. */
export function appErrorKind(error: unknown) {
	if (isStaleBuildError(error)) return "stale-build";
	if (error instanceof TypeError) return "type-error";
	if (error instanceof SyntaxError) return "syntax-error";
	return error instanceof Error ? "error" : "unknown";
}

export function AppError({ error, reset }: ErrorComponentProps) {
	// An old tab on a newer deploy: reload onto it (once) instead of this card.
	const { stale, reloading } = useStaleBuildRecovery(error);
	useEffect(() => {
		reportAppError(error, "app");
		// A chat open when its session ended (signed out elsewhere, expired,
		// revoked) can fail on the first data that comes back without it:
		// a fresh load shows sign-in, so go there instead of this card.
		void reloadWhenSignedOut();
	}, [error]);
	if (stale)
		return (
			<AppStatus
				title={reloading ? "Updating ytimesy" : "Update available"}
				detail={
					reloading
						? "A new version is ready. Reloading…"
						: "A new version is ready. Reload to continue."
				}
			>
				{/* Tells the bottom-right update card (styles.css) to stand down: this screen is the one Reload. */}
				<span hidden data-stale-build-card />
				{reloading ? null : (
					<button
						type="button"
						className="setup-primary"
						onClick={() => window.location.reload()}
					>
						Reload
					</button>
				)}
			</AppStatus>
		);
	return (
		<AppStatus title="Something went wrong" detail={appErrorDetail(error)}>
			{reset ? (
				<button type="button" className="setup-primary" onClick={reset}>
					Try again
				</button>
			) : null}
			<a className="setup-back" href="/">
				Go home
			</a>
		</AppStatus>
	);
}

const SIGNED_OUT_RELOAD_KEY = "ytimesy-signed-out-reload";

/** Reloads once (not again within a minute) when the browser has no session. */
export async function reloadWhenSignedOut(
	fetchSession: () => Promise<Response> = () =>
		fetch("/api/auth/get-session", {
			credentials: "same-origin",
			cache: "no-store",
		}),
	page: {
		readonly reload: () => void;
		readonly storage: Pick<Storage, "getItem" | "setItem"> | null;
		readonly now: () => number;
	} = {
		reload: () => window.location.reload(),
		storage: typeof sessionStorage === "undefined" ? null : sessionStorage,
		now: () => Date.now(),
	},
): Promise<boolean> {
	try {
		const response = await fetchSession();
		if (!response.ok) return false;
		if ((await response.json()) !== null) return false;
	} catch {
		return false;
	}
	const last = Number(page.storage?.getItem(SIGNED_OUT_RELOAD_KEY) ?? 0);
	if (page.now() - last < 60_000) return false;
	page.storage?.setItem(SIGNED_OUT_RELOAD_KEY, String(page.now()));
	page.reload();
	return true;
}

/** Sends the error's message and stack (never page data) to the server log. */
function reportAppError(error: unknown, boundary: "app" | "route") {
	if (typeof window === "undefined") return;
	try {
		const body = JSON.stringify({
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? (error.stack ?? "") : "",
			path: window.location.pathname,
			build: BUILD_ID,
			kind: appErrorKind(error),
			boundary,
		});
		const blob = new Blob([body], { type: "application/json" });
		if (!navigator.sendBeacon?.("/api/client-error", blob))
			void fetch("/api/client-error", {
				method: "POST",
				body,
				headers: { "content-type": "application/json" },
				keepalive: true,
			}).catch(() => {});
	} catch {}
}

export function appErrorDetail(error: unknown) {
	if (error instanceof Error && isUserFacingAppError(error.message)) {
		return error.message.trim();
	}
	return "Try again, or go home.";
}

function isUserFacingAppError(message: string) {
	const text = message.trim();
	if (!text || text.length > 140) return false;
	// A JavaScript fault, not a message for people.
	if (
		/cannot read propert|is not a function|is not defined|is not iterable|undefined|null\b/i.test(
			text,
		)
	)
		return false;
	if (!/\s/.test(text)) return false;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject terminal escape sequences in user-facing error copy.
	return !/parse_error|transform failed|expected ['`]|ansi|src\/|\.tsx?:|node_modules|stack|exception|at \S+\s+\(|\u001b|\[\d{1,3}m/i.test(
		text,
	);
}

/**
 * The error screen of one route's own view (the router's default): the rest
 * of the page stays, and "Try again" runs the route's loader again without a
 * full reload. An old tab on a newer deploy reloads once instead.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
	const router = useRouter();
	const { stale, reloading } = useStaleBuildRecovery(error);
	useEffect(() => {
		reportAppError(error, "route");
	}, [error]);
	const retry = () => {
		reset?.();
		void router.invalidate();
	};
	return (
		<section className="route-error" role="alert" data-route-error>
			<h2>
				{stale
					? reloading
						? "Updating ytimesy"
						: "Update available"
					: "This view hit a problem"}
			</h2>
			<p>
				{stale
					? reloading
						? "A new version is ready. Reloading…"
						: "A new version is ready. Reload to continue."
					: appErrorDetail(error)}
			</p>
			{reloading ? null : (
				<button
					type="button"
					className="setup-primary"
					onClick={stale ? () => window.location.reload() : retry}
				>
					{stale ? "Reload" : "Try again"}
				</button>
			)}
		</section>
	);
}
