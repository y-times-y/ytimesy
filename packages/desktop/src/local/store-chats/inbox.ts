/**
 * The runner's sealed-inbox hook (docs/design/local-first-chats.md 3.6): a
 * message another of the person's devices sent while this computer was away is
 * opened by the runner with this computer's sealing key and handed here. It is
 * written to the local store (durable, sealed again under the store's key,
 * once per message id) BEFORE this returns, because the runner acknowledges
 * after it and the server deletes its copy at the ack. A store that cannot
 * write throws: the message is not acknowledged and the server keeps it.
 */
import type { SealingKey } from "../../../../../src/domain/sealed-box.ts";
import type { DeviceHubOptions } from "../../../../../src/server/jobs/device-runner.ts";
import type { ChatStore } from "./store.ts";

export function storeInboxHook(
	store: ChatStore,
	keys: () => readonly SealingKey[],
	/** Called once a message is durable (or was already): the runner starts what waits. */
	onStored?: () => void,
): NonNullable<DeviceHubOptions["inbox"]> {
	return {
		keys,
		store: async (message) => {
			const outcome = store.storeInboxMessage({
				chatId: message.chatId,
				messageId: message.messageId,
				plaintext: message.plaintext,
			});
			if (outcome === "stored")
				console.log(
					JSON.stringify({
						ytimesy: "local-inbox-stored",
						bytes: message.plaintext.byteLength,
					}),
				);
			onStored?.();
		},
	};
}
