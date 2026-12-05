/**
 * Memory recall rides on a turn's first request and used to be waited for in
 * full: about 1.25 s of a 9 s calm chat. It is fast or it is left out: past the
 * budget the first reply goes out without recalled memory (the memory itself is
 * untouched, and later steps and chats recall as usual).
 */
export const DEFAULT_RECALL_BUDGET_MS = 400;

/** YTIMESY_MEMORY_RECALL_BUDGET_MS: whole milliseconds, 0 for no limit; anything else is the default. */
export function recallBudgetMs(value: string | undefined): number {
	const text = (value ?? "").trim();
	if (!/^\d+$/.test(text)) return DEFAULT_RECALL_BUDGET_MS;
	return Number(text);
}

/**
 * What `work` answers when it is ready within `budgetMs`; undefined once the
 * budget has passed (`onSkipped` is told), after which whatever `work` does,
 * failure included, is ignored. A failure inside the budget is passed on, as
 * it always was. A budget of 0 waits as long as `work` takes.
 */
export async function withRecallBudget<T>(
	work: Promise<T>,
	budgetMs: number,
	onSkipped?: (budgetMs: number) => void,
): Promise<T | undefined> {
	if (budgetMs <= 0) return work;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<"expired">((resolve) => {
		timer = setTimeout(() => resolve("expired"), budgetMs);
	});
	try {
		const first = await Promise.race([work, expired]);
		if (first !== "expired") return first as T;
		work.catch(() => {});
		onSkipped?.(budgetMs);
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}
