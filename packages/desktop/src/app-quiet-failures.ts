/**
 * The desktop app's own failures as quiet failures (docs/quiet-failures.md):
 * the main process, the page's renderer process and the local runner (the
 * worker that runs chats on this computer), and each failed tool call of a
 * turn here. Main does not send them: it hands them to the app's page, which
 * reports them like its own (the person's "Share usage and crash reports"
 * choice, the page's limits, the signed-in session). Kept here, at most 50,
 * until a page listens.
 *
 * Only fixed words leave this module: a kind, a typed reason, a tool's name
 * from a fixed list, an error's class name and the process. Never a message,
 * a tool's input or output, a path or an id.
 */
import { errorClassOf } from "../../../src/domain/diagnostics-event.ts";
import {
	QUIET_RENDERER_REASONS,
	type QuietAttempt,
	type QuietFailureKind,
	type QuietField,
	type QuietProcess,
	quietToolControl,
	quietToolReason,
} from "../../../src/domain/quiet-failure.ts";

/** What the page is handed: the page builds the event from it (quietFailureEvent). */
export type AppQuietFailure = {
	readonly kind: QuietFailureKind;
	readonly control?: QuietAttempt;
	readonly field?: QuietField;
	readonly errorClass?: string;
	readonly process: QuietProcess;
};

/** A turn's items as the runner hands them over (turn-progress). */
type ProgressItem = {
	readonly kind: string;
	readonly id: string;
	readonly status?: string;
	readonly tool?: string;
	readonly output?: string | null;
	readonly exitCode?: number | null;
};

export const MAX_KEPT = 50;
const SAME_FAILURE_MS = 60_000;
const PER_MINUTE = 30;
/** Failed tool items already told (per chat and item), bounded. */
const MAX_SEEN_ITEMS = 2_000;

export function createAppQuietFailures(options: {
	/** Hands one failure to every listening app page; returns how many got it. */
	readonly deliver: (failure: AppQuietFailure) => number;
	readonly now?: () => number;
}) {
	const now = options.now ?? Date.now;
	const kept: AppQuietFailure[] = [];
	const lastSent = new Map<string, number>();
	const recent: number[] = [];
	const seenItems = new Set<string>();

	const record = (failure: AppQuietFailure) => {
		const at = now();
		const key = `${failure.kind}|${failure.control ?? ""}|${failure.field ?? ""}|${failure.errorClass ?? ""}`;
		const previous = lastSent.get(key);
		if (previous !== undefined && at - previous < SAME_FAILURE_MS) return;
		while (recent.length && at - (recent[0] as number) >= SAME_FAILURE_MS)
			recent.shift();
		if (recent.length >= PER_MINUTE) return;
		lastSent.set(key, at);
		recent.push(at);
		if (options.deliver(failure) > 0) return;
		kept.push(failure);
		if (kept.length > MAX_KEPT) kept.shift();
	};

	const errorClass = (error: unknown) => errorClassOf(error);

	return {
		mainError(
			field:
				| "uncaught-exception"
				| "unhandled-rejection"
				| "child-process-gone",
			error?: unknown,
		) {
			record({
				kind: "main-error",
				field,
				...(error === undefined ? {} : { errorClass: errorClass(error) }),
				process: "main",
			});
		},
		rendererGone(reason: string) {
			record({
				kind: "renderer-gone",
				field: (QUIET_RENDERER_REASONS as readonly string[]).includes(reason)
					? (reason as QuietField)
					: "abnormal-exit",
				process: "renderer",
			});
		},
		workerError(
			field: "worker-error" | "worker-exit" | "unhandled-rejection",
			className?: string,
		) {
			record({
				kind: "worker-error",
				field,
				...(className === undefined
					? {}
					: { errorClass: errorClass({ name: className }) }),
				process: "runner",
			});
		},
		turnFailed(className?: string) {
			record({
				kind: "turn-failed",
				...(className === undefined
					? {}
					: { errorClass: errorClass({ name: className }) }),
				process: "runner",
			});
		},
		/** A turn's items: each tool call that failed is told once. */
		turnProgress(event: {
			readonly sessionId: string;
			readonly items: readonly unknown[];
		}) {
			for (const raw of event.items) {
				const item = raw as ProgressItem;
				if (item?.status !== "failed") continue;
				const control = quietToolControl(item);
				if (!control) continue;
				const seen = `${event.sessionId}|${item.id}`;
				if (seenItems.has(seen)) continue;
				seenItems.add(seen);
				if (seenItems.size > MAX_SEEN_ITEMS) {
					const oldest = seenItems.values().next().value;
					if (oldest !== undefined) seenItems.delete(oldest);
				}
				record({
					kind: "tool-failed",
					control,
					field: quietToolReason(
						typeof item.output === "string" ? item.output : null,
						{ exitCode: item.exitCode ?? null },
					),
					process: "runner",
				});
			}
		},
		/** What was kept while no page listened, oldest first; emptied. */
		drain() {
			return kept.splice(0);
		},
	};
}
