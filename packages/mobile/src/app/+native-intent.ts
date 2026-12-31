/**
 * A browser that hands an answer back (`ytimesy://sign-in`, `ytimesy://github`)
 * is read by the screen that opened it. The address is not a screen to go to.
 */
export function redirectSystemPath({
	path,
	initial,
}: {
	path: string;
	initial: boolean;
}) {
	if (!/^ytimesy:\/\/(?:sign-in|github)\b/i.test(path)) return path;
	return initial ? "/" : null;
}
