/**
 * Whether the person is still on the page they were on when this was made. A
 * new project is selected once the lists are read again, which takes as long
 * as the server does: whoever opened a chat meanwhile stays in it.
 */
export function stillHere(
	path: () => string = () => window.location.pathname,
): () => boolean {
	const from = path();
	return () => path() === from;
}
