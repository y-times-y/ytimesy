/**
 * Whether local storage is active in the app (main process side of the seam;
 * the page's side is src/domain/local-first-active.ts). Today the development
 * flag; to be swapped for the server rollout allowlist. Session import is
 * refused whenever this is false.
 */
export function localFirstActive(env: NodeJS.ProcessEnv = process.env) {
	return Boolean(env.YTIMESY_LOCAL_FIRST?.trim());
}
