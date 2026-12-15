import {
	looksLikeErrorToast,
	type QuietControl,
	type QuietFailureInput,
	type QuietMismatchField,
} from "#/domain/quiet-failure";

/**
 * The quiet-failure watchers (docs/quiet-failures.md), pure: the page (see
 * quiet-failure-page.ts) tells them what the person used and how to look for
 * its effect, and calls `tick` with the clock. A control whose effect is not
 * seen in its time, a send never taken by its chat or computer, a shown
 * model or place that keeps differing from the held one, an error toast and
 * a page error each become one report. A look that throws counts as not seen.
 */

/** How long each control's effect may take to show. */
export const EFFECT_WITHIN_MS: Record<Exclude<QuietControl, "none">, number> = {
	"model-pick": 3_000,
	// A move to a computer makes a worktree first; the strip shows "Moving…" at once.
	"place-toggle": 15_000,
	archive: 6_000,
	rename: 6_000,
	send: 6_000,
	stop: 15_000,
	"new-chat": 4_000,
	attach: 5_000,
};

/** After a send shows, how long its chat or computer has to take it (the page marks it stalled at 30 s). */
export const SEND_DELIVERY_MS = 40_000;
/** A shown model or place must differ this long before it counts (a read landing, a move). */
export const MISMATCH_AFTER_MS = 4_000;
/** An error toast within this time of a control names that control. */
export const CONTROL_RECENT_MS = 10_000;

type Look = () => boolean;
type Expected = {
	readonly control: Exclude<QuietControl, "none">;
	readonly seen: Look;
	readonly deadline: number;
	readonly delivered?: Look;
};

const safely = (look: Look) => {
	try {
		return look();
	} catch {
		return false;
	}
};

export function createQuietFailureWatch(
	report: (input: QuietFailureInput) => void,
) {
	let expected: Expected[] = [];
	let deliveries: { delivered: Look; deadline: number }[] = [];
	const mismatchSince = new Map<string, number>();
	const told = new Set<string>();
	let last: { control: QuietControl; at: number } = {
		control: "none",
		at: Number.NEGATIVE_INFINITY,
	};
	const tell = (input: QuietFailureInput) => {
		try {
			report(input);
		} catch {
			// Reporting never breaks the page.
		}
	};

	return {
		/** The person used a control; `seen` looks for its effect. A send also says how to tell it was delivered. */
		used(
			control: Exclude<QuietControl, "none">,
			seen: Look,
			now: number,
			options: { delivered?: Look; withinMs?: number } = {},
		) {
			last = { control, at: now };
			expected.push({
				control,
				seen,
				deadline: now + (options.withinMs ?? EFFECT_WITHIN_MS[control]),
				...(options.delivered ? { delivered: options.delivered } : {}),
			});
		},

		tick(now: number) {
			const waiting: Expected[] = [];
			for (const entry of expected) {
				if (safely(entry.seen)) {
					if (entry.delivered)
						deliveries.push({
							delivered: entry.delivered,
							deadline: now + SEND_DELIVERY_MS,
						});
				} else if (now >= entry.deadline)
					tell({ kind: "no-effect", control: entry.control });
				else waiting.push(entry);
			}
			expected = waiting;
			deliveries = deliveries.filter((entry) => {
				if (now < entry.deadline) return true;
				if (!safely(entry.delivered))
					tell({ kind: "send-undelivered", control: "send" });
				return false;
			});
		},

		/** One look at a field of the open chat (`key` stays here: it is never reported). */
		look(
			field: QuietMismatchField,
			key: string,
			mismatched: boolean,
			now: number,
		) {
			const id = `${field}:${key}`;
			if (!mismatched) {
				mismatchSince.delete(id);
				return;
			}
			const since = mismatchSince.get(id) ?? now;
			mismatchSince.set(id, since);
			if (now - since < MISMATCH_AFTER_MS || told.has(id)) return;
			told.add(id);
			tell({ kind: "state-mismatch", field });
		},

		/** A toast appeared; its words are read here only. */
		toast(
			toast: { readonly type: string; readonly text: string },
			now: number,
		) {
			if (!looksLikeErrorToast(toast)) return;
			tell({
				kind: "error-toast",
				control: now - last.at <= CONTROL_RECENT_MS ? last.control : "none",
			});
		},

		pageError(error: unknown, now: number) {
			tell({
				kind: "page-error",
				control: now - last.at <= CONTROL_RECENT_MS ? last.control : "none",
				error,
			});
		},
	};
}

export type QuietFailureWatch = ReturnType<typeof createQuietFailureWatch>;
