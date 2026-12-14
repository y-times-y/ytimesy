/**
 * A page loaded on a chat that lives on a computer (a local-only user's: the
 * server has no record of it) opens the server's own latest chat, because the
 * server cannot name the chat. Once a computer's own list is read and holds
 * the chat the address names, that is the chat to open: this answers which
 * one, and on which computer, or null while there is nothing to change.
 */
export function computerChatForAddress(input: {
	readonly addressChatId: string | null | undefined;
	readonly openChatId: string | null | undefined;
	/**
	 * Another chat opened since the page loaded (the page's own opener of the
	 * address's chat, or the person's click): the address is not followed again,
	 * or it would open over the person's click while the address bar still names it.
	 */
	readonly openedSinceLoad?: boolean;
	readonly computers: readonly {
		readonly id: string;
		readonly list:
			| {
					readonly status: "ok";
					readonly rows: readonly { readonly id: string }[];
			  }
			| { readonly status: string };
	}[];
}): { readonly chatId: string; readonly deviceId: string } | null {
	const { addressChatId } = input;
	if (
		!addressChatId ||
		addressChatId === input.openChatId ||
		input.openedSinceLoad
	)
		return null;
	for (const computer of input.computers) {
		const { list } = computer;
		if (
			list.status === "ok" &&
			"rows" in list &&
			list.rows.some((row) => row.id === addressChatId)
		)
			return { chatId: addressChatId, deviceId: computer.id };
	}
	return null;
}
