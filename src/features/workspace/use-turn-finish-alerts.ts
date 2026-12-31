import { useEffect, useRef } from "react";
import {
	noticeBody,
	noticeSetting,
	noticeShows,
} from "#/domain/thread-notices";
import {
	finishedChats,
	type SeenChat,
	tabTitle,
	type WatchedChat,
} from "#/domain/turn-finish-alerts";
import {
	requestNotificationPermission,
	showNotification,
} from "../app/safe-notification";
import {
	announceLooking,
	lookingElsewhere,
	noticeSettings,
	pageInFront,
} from "./notice-settings-store";
import { noteShownThread, ringsHere } from "./say-here";

/**
 * A thread that finishes, fails or needs the person shows a desktop
 * notification, unless they are looking at that very thread; clicking it opens
 * the thread. While the page is in the background its title gets a dot too.
 */
export function useTurnFinishAlerts(
	chats: readonly WatchedChat[],
	onOpenChat: (chatId: string) => void,
	/** The thread this window shows; null behind Settings or another page. */
	shownChatId: string | null,
) {
	useEffect(() => announceLooking(shownChatId), [shownChatId]);
	useEffect(() => noteShownThread(shownChatId), [shownChatId]);
	const seen = useRef<ReadonlyMap<string, SeenChat>>(new Map());
	const openChat = useRef(onOpenChat);
	openChat.current = onOpenChat;
	// Every render: a cheap look at which chats stopped running since the last.
	useEffect(() => {
		const { finished, seen: now } = finishedChats(seen.current, chats);
		seen.current = now;
		const inFront = pageInFront();
		const told = finished.filter((chat) =>
			noticeShows({
				chatId: chat.id,
				outcome: chat.outcome,
				settings: noticeSettings(),
				onScreen: inFront ? shownChatId : null,
				elsewhere: inFront ? null : lookingElsewhere(),
				now: Date.now(),
			}),
		);
		if (told.length === 0) return;
		if (!inFront) document.title = tabTitle(document.title, true);
		for (const chat of told) {
			// Away from this computer: their phone rings.
			const onlyHere = chats.find(({ id }) => id === chat.id)?.onlyHere;
			if (!onlyHere && !ringsHere(noticeSetting(chat.outcome))) continue;
			showNotification(
				chat.title,
				{
					body: noticeBody(chat.outcome, chat.waitingOn),
					tag: `ytimesy-turn-${chat.id}`,
					icon: "/brand/github-avatar.png",
				},
				() => openChat.current(chat.id),
			);
		}
	});

	useEffect(() => {
		const back = () => {
			if (pageInFront()) document.title = tabTitle(document.title, false);
		};
		document.addEventListener("visibilitychange", back);
		window.addEventListener("focus", back);
		return () => {
			document.removeEventListener("visibilitychange", back);
			window.removeEventListener("focus", back);
		};
	}, []);
}

/** Asks once, from a send, whether finished turns may show desktop notifications. */
export function askForFinishNotifications() {
	requestNotificationPermission();
}
