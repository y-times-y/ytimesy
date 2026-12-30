const METADATA = "http://169.254.169.254/latest";
const TIMEOUT_MS = 2_000;

/**
 * Whether AWS is taking this box out of its group (the group shrinks, or the
 * box is replaced). Read from the instance's own metadata, so it needs no
 * permission. The group's lifecycle hook keeps the box up while it finishes
 * its turns (infra/turn-box/scaling.py). Unreadable is "not leaving": a box
 * never stops working because metadata did not answer.
 */
export async function boxIsLeaving(
	read: typeof fetch = fetch,
): Promise<boolean> {
	try {
		const token = await read(`${METADATA}/api/token`, {
			method: "PUT",
			headers: { "X-aws-ec2-metadata-token-ttl-seconds": "60" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!token.ok) return false;
		const state = await read(
			`${METADATA}/meta-data/autoscaling/target-lifecycle-state`,
			{
				headers: { "X-aws-ec2-metadata-token": await token.text() },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			},
		);
		return state.ok && (await state.text()).trim() === "Terminated";
	} catch {
		return false;
	}
}
