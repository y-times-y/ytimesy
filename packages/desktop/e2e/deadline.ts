/** Thrown when a journey is still waiting shortly before its test's own time limit. */
export class JourneyHung extends Error {}

/**
 * Ends a journey that hangs a little before the test runner does. The runner's
 * own timeout runs no `catch`, so it keeps no evidence and leaves the app open.
 */
export async function withDeadline<T>(
	work: Promise<T>,
	ms: number,
	step: () => string,
): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new JourneyHung(
								`The journey hung: after ${Math.round(ms / 1000)} s it was still at "${step()}"`,
							),
						),
					ms,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
