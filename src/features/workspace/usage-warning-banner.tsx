import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import {
	decideReferralPrompt,
	type ReferralPromptKind,
} from "#/domain/referral-prompt";
import { usageNotice } from "#/domain/usage-warning";
import { infrastructureUsageFn } from "./infrastructure-usage.fn";
import {
	referralPromptDismissedFn,
	referralPromptShownFn,
} from "./referral.fn";
import {
	ReferralInviteCard,
	referralOfferText,
	UseResetButton,
	useReferral,
} from "./referral-invite";
import {
	anyChatTurn,
	pollUnlessPushed,
	useHubDelivery,
	useHubRead,
} from "./user-hub-store";

/**
 * Cloud usage moves while chats' machines run. While the user's hub pushes,
 * it is read again when a chat's turn starts or ends, at most this often;
 * otherwise it is polled at this interval.
 */
export const USAGE_READ_MS = 60_000;

const DISMISSED_USAGE_WARNING = "ytimesy:dismissed-usage-warning";

/**
 * Heads-up in the workspace once 80% of either cloud usage window is used,
 * and again when one runs out. Dismissing hides it for this browser session
 * until the next 10% step. An auto-reset account also gets a notice once
 * per reset of a window it would otherwise have been refused by.
 *
 * The referral invitation joins these notices rarely (decideReferralPrompt):
 * once as a warm-up, then at most once per usage window, and never while a
 * turn runs.
 */
export function UsageWarningBanner({
	turnRunning = false,
}: {
	turnRunning?: boolean;
}) {
	const readUsage = useServerFn(infrastructureUsageFn);
	const delivery = useHubDelivery();
	const usage = useQuery({
		queryKey: ["infrastructure-usage"],
		queryFn: () => readUsage(),
		refetchInterval: pollUnlessPushed(delivery, USAGE_READ_MS),
		retry: false,
	});
	useHubRead(anyChatTurn, () => void usage.refetch({ cancelRefetch: false }), {
		minIntervalMs: USAGE_READ_MS,
	});
	const warning = usage.data ? usageNotice(usage.data) : null;
	const step = warning
		? `${warning.level}:${warning.window}:${warning.resetAt ?? Math.floor(warning.usedPercent / 10)}`
		: null;
	const [dismissed, setDismissed] = useState(() => {
		try {
			return sessionStorage.getItem(DISMISSED_USAGE_WARNING);
		} catch {
			return null;
		}
	});
	const referral = useReferral();
	const cache = useQueryClient();
	const markShown = useServerFn(referralPromptShownFn);
	const markDismissed = useServerFn(referralPromptDismissedFn);
	const windowKey = warning
		? (() => {
				const window = usage.data?.windows.find((w) => w.id === warning.window);
				return `${warning.window}:${window?.resetsAt ?? "open"}`;
			})()
		: null;
	// The invitation stays up once chosen, until it is dismissed.
	const [invite, setInvite] = useState<{
		kind: ReferralPromptKind;
		windowKey: string | null;
	} | null>(null);
	const [closed, setClosed] = useState(false);
	const decision =
		referral && usage.data && !invite && !closed
			? decideReferralPrompt({
					enabled: true,
					capped: referral.rewardsInPeriod >= referral.rewardsCap,
					rewardedAsReferred: referral.rewardedAsReferred,
					completedTurns: referral.completedTurns,
					warmupShownAt: referral.warmupShownAt,
					lastWindowKey: referral.lastWindowKey,
					dismissedAt: referral.dismissedAt,
					turnRunning,
					notice: warning?.level ?? null,
					windowKey,
					now: Date.now(),
				})
			: null;
	useEffect(() => {
		if (!decision) return;
		setInvite({ kind: decision, windowKey });
		markShown({ data: { kind: decision, windowKey } })
			.then(() => cache.invalidateQueries({ queryKey: ["referral"] }))
			.catch(() => undefined);
	}, [decision, windowKey, markShown, cache]);
	const showInvite =
		referral &&
		!closed &&
		!turnRunning &&
		invite &&
		(invite.kind === "warmup"
			? !warning
			: warning && warning.level !== "reset");
	const closeInvite = () => {
		setClosed(true);
		markDismissed()
			.then(() => cache.invalidateQueries({ queryKey: ["referral"] }))
			.catch(() => undefined);
	};
	if (showInvite && referral && invite.kind === "warmup")
		return (
			<ReferralInviteCard
				title="Know someone who'd like ytimesy?"
				message={referralOfferText(
					referral.rewardsInPeriod >= referral.rewardsCap,
				)}
				link={referral.link}
				onDismiss={closeInvite}
			/>
		);
	if (!warning || dismissed === step) return null;
	// A full window with a reset banked: the person chooses to use it.
	const resetButton =
		warning.level === "exhausted" && (referral?.readyResets ?? 0) > 0 ? (
			<UseResetButton />
		) : null;
	const dismiss = () => {
		if (showInvite) closeInvite();
		setDismissed(step);
		try {
			if (step) sessionStorage.setItem(DISMISSED_USAGE_WARNING, step);
		} catch {
			// Dismissal is a convenience; it may not persist.
		}
	};
	// The invitation takes the place of the heads-up or limit notice it was
	// chosen for; a notice that a window was reset stays as it is.
	if (showInvite && referral)
		return (
			<ReferralInviteCard
				title={
					warning.level === "exhausted"
						? "Your usage window is full"
						: "Your usage window is nearly full"
				}
				message={`${warning.message} ${referralOfferText(referral.rewardsInPeriod >= referral.rewardsCap)}`}
				link={referral.link}
				onDismiss={dismiss}
				action={resetButton}
			/>
		);
	return (
		<div
			className="usage-warning-banner"
			data-level={warning.level}
			role="status"
		>
			<p>{warning.message}</p>
			{resetButton}
			<button type="button" onClick={dismiss}>
				Dismiss
			</button>
		</div>
	);
}
