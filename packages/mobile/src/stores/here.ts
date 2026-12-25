import { createRef } from "react";
import { Keyboard } from "react-native";
import type { DrawerLayoutMethods } from "react-native-gesture-handler/ReanimatedDrawerLayout";
import { create } from "zustand";
import type { Chat, Project } from "@/lib/chats";
import { readStored, writeStored } from "@/lib/storage";
import { useApp } from "./app";

type Here = {
	/** The project last worked in, kept for the next start. */
	readonly projectId: string | null;
	/** The thread on screen; null is one not started yet. */
	readonly chatId: string | null;
	/** Counts openings, so each gets a fresh screen. */
	readonly opened: number;
	/** The person asked for a new thread: the keyboard comes with it. */
	readonly typing: boolean;
};

const PROJECT_KEY = "project";

export const useHere = create<Here>(() => ({
	projectId: readStored<string>(PROJECT_KEY),
	chatId: null,
	opened: 0,
	typing: false,
}));

/** The project a new thread starts in: the last one, else the most recently active. */
export function startingProject(
	projects: readonly Project[],
	chats: readonly Pick<Chat, "projectId">[],
	last: string | null,
) {
	const known = (id: string | null | undefined) =>
		projects.find((project) => project.id === id);
	return known(last) ?? known(chats[0]?.projectId) ?? projects[0];
}

export const sidebar = createRef<DrawerLayoutMethods>();

export function openSidebar() {
	Keyboard.dismiss();
	sidebar.current?.openDrawer();
}

function show(projectId: string, chatId: string | null, typing: boolean) {
	Keyboard.dismiss();
	writeStored(PROJECT_KEY, projectId);
	useHere.setState(({ opened }) => ({
		projectId,
		chatId,
		typing,
		opened: opened + 1,
	}));
	sidebar.current?.closeDrawer();
}

export const openChat = (chat: Pick<Chat, "id" | "projectId">) =>
	useHere.getState().chatId === chat.id
		? sidebar.current?.closeDrawer()
		: show(chat.projectId, chat.id, false);

export const newThread = (projectId: string) => show(projectId, null, true);

/** The thread on screen is gone: a new one in its project takes its place. */
export function leaveChat(chat: Pick<Chat, "id" | "projectId">) {
	if (useHere.getState().chatId !== chat.id) return;
	useHere.setState(({ opened }) => ({
		chatId: null,
		typing: false,
		opened: opened + 1,
	}));
}

/** A new thread got its id with its first message. The screen stays. */
export const nameChat = (chatId: string) => useHere.setState({ chatId });

useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn)
		useHere.setState({ projectId: null, chatId: null, typing: false });
});
