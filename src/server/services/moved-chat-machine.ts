export type ChatMachine = { ref: string | null; named: boolean; shared: boolean; ranInCloud: boolean; checkouts: string[] };
export const chatMachineWork = async (_m: never, _c: ChatMachine | null) => ({ ok: true, found: [] as string[] });
export const removeChatMachine = chatMachineWork;
