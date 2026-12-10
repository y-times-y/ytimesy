/**
 * A dialog that is taken out of the page while it is open (its parent closes in
 * the same moment) must leave nothing behind: Radix sets `pointer-events: none`
 * on the body while a modal is open, and a lock left there makes the whole app
 * look frozen. Called after the dialog goes: if no other modal is open, the body
 * is handed back.
 */
export type LockDoc = {
	querySelector(selector: string): unknown;
	body: { style: { pointerEvents: string } };
};

export function releaseModalLocks(doc: LockDoc = document) {
	if (doc.querySelector('[role="dialog"], [role="alertdialog"]')) return false;
	let released = false;
	if (doc.body.style.pointerEvents === "none") {
		doc.body.style.pointerEvents = "";
		released = true;
	}
	return released;
}

/** `promise`, or the `fallback` value once `ms` have passed (the promise's later answer is dropped). */
export async function withinTime<T, F>(
	promise: Promise<T>,
	ms: number,
	fallback: F,
): Promise<T | F> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<F>((resolve) => {
				timer = setTimeout(() => resolve(fallback), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
