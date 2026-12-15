const CHAT_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAT_PATH = /^\/thread\/([^/]+)\/?$/;

/**
 * A chat's address is `/thread/<id>`. The page itself is one route that reads
 * `/?chat=<id>` (older links, memory sources and GitHub wake-ups still use it),
 * so the router maps one to the other: that keeps a switch between chats on
 * one page instead of mounting a new one.
 *
 * The full pages of the left sidebar have their own addresses the same way:
 * `/issues`, `/pull-requests` and `/memory` are the page with `?page=<name>`.
 */

/** A full page of the left sidebar, shown in place of the chat. */
export type WorkspacePage = "issues" | "pull-requests" | "memory";
const PAGES: readonly WorkspacePage[] = ["issues", "pull-requests", "memory"];
const PAGE_PATH = /^\/(issues|pull-requests|memory)\/?$/;

/** The full page a value names (a `page` search parameter, say); null for anything else. */
export function asWorkspacePage(value: unknown): WorkspacePage | null {
	return PAGES.find((page) => page === value) ?? null;
}

/** The chat a browser address names, as `/thread/<id>` or `/?chat=<id>`; null for any other address. */
export function chatIdInAddress(location: {
	readonly pathname: string;
	readonly search: string;
}): string | null {
	const fromPath = CHAT_PATH.exec(location.pathname)?.[1];
	if (fromPath) return CHAT_ID.test(fromPath) ? fromPath : null;
	if (location.pathname !== "/") return null;
	const fromQuery = new URLSearchParams(location.search).get("chat");
	return fromQuery && CHAT_ID.test(fromQuery) ? fromQuery : null;
}

/** The full page a browser address names, as `/issues` (and so on) or `/?page=issues`; null for any other address. */
export function pageInAddress(location: {
	readonly pathname: string;
	readonly search: string;
}): WorkspacePage | null {
	const fromPath = PAGE_PATH.exec(location.pathname)?.[1];
	if (fromPath) return asWorkspacePage(fromPath);
	if (location.pathname !== "/") return null;
	return asWorkspacePage(new URLSearchParams(location.search).get("page"));
}

/** The router's input: `/thread/<id>` is the page with that chat open, `/issues` the page with Issues open. */
export function chatAddressInput({ url }: { url: URL }): URL | undefined {
	const id = CHAT_PATH.exec(url.pathname)?.[1];
	if (id && CHAT_ID.test(id)) {
		url.pathname = "/";
		url.searchParams.set("chat", id);
		return url;
	}
	const page = asWorkspacePage(PAGE_PATH.exec(url.pathname)?.[1]);
	if (!page) return undefined;
	url.pathname = "/";
	url.searchParams.set("page", page);
	return url;
}

/** The router's output: the page with a chat open is shown as `/thread/<id>`, with a full page open as `/issues` (and so on). */
export function chatAddressOutput({ url }: { url: URL }): URL | undefined {
	if (url.pathname !== "/") return undefined;
	const page = asWorkspacePage(url.searchParams.get("page"));
	if (page) {
		url.searchParams.delete("page");
		url.searchParams.delete("chat");
		url.pathname = `/${page}`;
		return url;
	}
	const id = url.searchParams.get("chat");
	if (!id || !CHAT_ID.test(id)) return undefined;
	url.searchParams.delete("chat");
	url.pathname = `/thread/${id}`;
	return url;
}

/**
 * `/issues` (and so on) while a full page is open, else `/thread/<id>`, or `/`
 * when no chat is open; other parameters are kept.
 */
export function chatAddress(
	current: { readonly search: string; readonly hash: string },
	chatId: string | null,
	page: WorkspacePage | null = null,
): string {
	const params = new URLSearchParams(current.search);
	params.delete("chat");
	params.delete("page");
	const query = params.toString();
	const path = page ? `/${page}` : chatId ? `/thread/${chatId}` : "/";
	return `${path}${query ? `?${query}` : ""}${current.hash}`;
}
