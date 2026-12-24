let chatsOpened = 0;

/** The person opened a chat from the page (a sidebar row): a project being added leaves them in it. */
export function noteChatOpened() {
	chatsOpened++;
}

/**
 * The person sent a message: they are in that chat now, a new one included. The
 * project being added took the screen from a first message that was answering.
 */
export const noteMessageSent = noteChatOpened;

/** The workspace's own addresses: a new chat, or an open one. */
const inWorkspace = (path: string) => path === "/" || /^\/thread\//.test(path);

/**
 * Whether the person is still where they added a project from, asked once the
 * lists are read again (as long as the server takes). Not when they opened a
 * chat or a page, or sent a message, meanwhile. A new chat started meanwhile still takes the new
 * project, though its address changed.
 */
export function stillHere(
	path: () => string = () => window.location.pathname,
): () => boolean {
	const from = path();
	const opened = chatsOpened;
	return () =>
		chatsOpened === opened && (path() === from || inWorkspace(path()));
}
