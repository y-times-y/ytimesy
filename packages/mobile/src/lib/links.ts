import { BASE_URL } from "./config";

/** A chat's page on the web. */
export const chatWebUrl = (projectId: string, chatId: string) =>
	`${BASE_URL}/?${new URLSearchParams({ project: projectId, chat: chatId })}`;
