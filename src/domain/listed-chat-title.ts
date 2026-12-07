type Titled = { readonly id: string; readonly title: string };

/**
 * The title every list the page holds gives an open chat: the open project's
 * chats, then every other project's, then this computer's own record (a chat
 * imported from a coding session is listed only there). A chat clicked in
 * the sidebar has its title at once, before its project's list is the open one.
 */
export function listedChatTitle(
	chatId: string | undefined,
	lists: {
		readonly open: readonly Titled[];
		readonly projects: readonly { readonly chats: readonly Titled[] }[];
		readonly local: ReadonlyMap<string, string> | null;
	},
): string | undefined {
	if (!chatId) return undefined;
	const fromOpen = lists.open.find((chat) => chat.id === chatId)?.title;
	if (fromOpen) return fromOpen;
	for (const group of lists.projects) {
		const found = group.chats.find((chat) => chat.id === chatId)?.title;
		if (found) return found;
	}
	return lists.local?.get(chatId);
}
