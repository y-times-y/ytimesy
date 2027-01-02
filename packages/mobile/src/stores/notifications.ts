import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect } from "react";
import { AppState, Linking, Platform } from "react-native";
import { create } from "zustand";
import { PHONE_AGENTS_CHANNEL, PHONE_AGENTS_TAG } from "#/domain/phone-agents";
import {
	type NotificationThread,
	notificationThread,
	PHONE_NOTIFICATION_CHANNEL,
	PHONE_NOTIFICATIONS_PATH,
	type PhoneNotificationSettings,
	type PhoneRegistration,
} from "#/domain/phone-notifications";
import { putJson } from "@/lib/api";
import { PUSH_TOKEN } from "@/lib/config";
import { readStored, writeStored } from "@/lib/storage";
import { refresh, useApp } from "./app";
import { openChat, useHere } from "./here";
import {
	endLiveBox,
	HAS_LIVE_BOX,
	keepLiveBox,
	liveBoxToken,
} from "./live-box";

const SETTINGS_KEY = "notifications";
/** Whether this app asked by itself: it does so once. */
const ASKED_KEY = "notifications-asked";
const ANDROID = Platform.OS === "android";
/** Android's one notification, or the box on an iPhone's Lock Screen. */
export const SHOWS_AGENTS = ANDROID || HAS_LIVE_BOX;
const DEFAULTS: PhoneNotificationSettings = {
	needsYou: true,
	finished: true,
	working: SHOWS_AGENTS,
};

/** The Expo project whose push service reaches this build; none, no notifications. */
const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
export const NOTIFICATIONS_OFFERED =
	PUSH_TOKEN !== null || typeof projectId === "string";

type State = PhoneNotificationSettings & {
	/** The system lets the app notify; null until it is asked. */
	readonly allowed: boolean | null;
};

export const useNotifications = create<State>(() => ({
	...DEFAULTS,
	...readStored<PhoneNotificationSettings>(SETTINGS_KEY),
	allowed: null,
}));

const threadOf = (
	notification: Notifications.Notification,
): NotificationThread | null =>
	notificationThread.safeParse(notification.request.content.data).data ?? null;

async function pushToken() {
	if (PUSH_TOKEN) return PUSH_TOKEN;
	return (
		await Notifications.getExpoPushTokenAsync({ projectId: String(projectId) })
	).data;
}

/** Tells the server where to reach this phone. Tried again at each start. */
async function register() {
	if (!useNotifications.getState().allowed || !useApp.getState().signedIn)
		return;
	const token = await pushToken();
	const { needsYou, finished, working } = useNotifications.getState();
	await putJson(PHONE_NOTIFICATIONS_PATH, {
		token,
		needsYou,
		finished,
		// An iPhone would stack the notification Android replaces in place.
		working: ANDROID && working,
		liveToken: working ? liveBoxToken() : null,
	} satisfies PhoneRegistration);
}

/** Set while the app keeps an iPhone's box. */
let box: ReturnType<typeof keepLiveBox> = null;

const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);

export async function readPermission() {
	const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
	// Android says "denied" before anyone was asked, so its status tells nothing.
	const open = canAskAgain && !readStored<boolean>(ASKED_KEY);
	useNotifications.setState({ allowed: granted || (open ? null : false) });
}

/** Asks once, when there is something to be told about: after a message is sent. */
export function offerNotifications() {
	if (!NOTIFICATIONS_OFFERED || useNotifications.getState().allowed !== null)
		return;
	writeStored(ASKED_KEY, true);
	useNotifications.setState({ allowed: false });
	quietly(
		Notifications.requestPermissionsAsync()
			.then(readPermission)
			.then(register)
			.then(() => box?.show()),
	);
}

/** Throws, with the switch back, when the server was not told. */
export async function setNotifications(
	change: Partial<PhoneNotificationSettings>,
) {
	const { needsYou, finished, working } = useNotifications.getState();
	const before = { needsYou, finished, working };
	const next = { ...before, ...change };
	useNotifications.setState(next);
	try {
		await register();
		writeStored(SETTINGS_KEY, next);
	} catch (error) {
		useNotifications.setState(before);
		throw error;
	}
	if (change.working === false && ANDROID)
		await Notifications.dismissNotificationAsync(PHONE_AGENTS_TAG);
	if (change.working === false) await endLiveBox();
	else if (change.working) box?.show();
}

/** The system asks once; after a no, its own settings have the switch. */
export async function allowNotifications() {
	const { canAskAgain } = await Notifications.requestPermissionsAsync();
	await readPermission();
	if (useNotifications.getState().allowed) {
		await register();
		box?.show();
	} else if (!canAskAgain) await Linking.openSettings();
}

/** A thread being read needs no notification about it. */
const onScreen = (thread: NotificationThread | null) =>
	AppState.currentState === "active" &&
	thread?.sessionId === useHere.getState().chatId;

function openFrom(response: Notifications.NotificationResponse | null) {
	const thread = response && threadOf(response.notification);
	if (!thread) return;
	Notifications.clearLastNotificationResponse();
	if (router.canDismiss()) router.dismissAll();
	openChat({ id: thread.sessionId, projectId: thread.projectId });
	void refresh();
}

/** A thread that is open takes its notifications with it. */
async function clearNotificationsOf(chatId: string) {
	for (const shown of await Notifications.getPresentedNotificationsAsync())
		if (threadOf(shown)?.sessionId === chatId)
			await Notifications.dismissNotificationAsync(shown.request.identifier);
}

export function useThreadNotifications(signedIn: boolean) {
	useEffect(() => {
		if (!NOTIFICATIONS_OFFERED || !signedIn) return;
		Notifications.setNotificationHandler({
			handleNotification: async (notification) => {
				const show = !onScreen(threadOf(notification));
				const agents = notification.request.identifier === PHONE_AGENTS_TAG;
				return {
					shouldShowBanner: show && !agents,
					shouldShowList: show,
					shouldPlaySound: show && !agents,
					shouldSetBadge: false,
				};
			},
		});
		const arrive = () => {
			quietly(readPermission().then(register));
			const { chatId } = useHere.getState();
			if (chatId) quietly(clearNotificationsOf(chatId));
		};
		if (ANDROID) {
			quietly(
				Notifications.setNotificationChannelAsync(PHONE_AGENTS_CHANNEL, {
					name: "Agents at work",
					// A Lock Screen hides what Android calls silent (LOW): this one is
					// shown, and has nothing to ring with.
					importance: Notifications.AndroidImportance.DEFAULT,
					sound: null,
					enableVibrate: false,
					lockscreenVisibility:
						Notifications.AndroidNotificationVisibility.PUBLIC,
					showBadge: false,
				}),
			);
			quietly(
				Notifications.setNotificationChannelAsync(PHONE_NOTIFICATION_CHANNEL, {
					name: "Threads",
					importance: Notifications.AndroidImportance.HIGH,
				}),
			);
		}
		arrive();
		// The server can only keep it up to date on a phone it may notify.
		box = keepLiveBox(
			() => {
				const { allowed, working } = useNotifications.getState();
				return allowed === true && working;
			},
			() => quietly(register()),
		);
		openFrom(Notifications.getLastNotificationResponse());
		const listeners = [
			Notifications.addNotificationResponseReceivedListener(openFrom),
			AppState.addEventListener("change", (state) => {
				if (state === "active") arrive();
			}),
		];
		const opened = useHere.subscribe(({ chatId }, before) => {
			if (chatId && chatId !== before.chatId)
				quietly(clearNotificationsOf(chatId));
		});
		return () => {
			box?.stop();
			box = null;
			// Signed out: nobody's work stays on the Lock Screen.
			if (!useApp.getState().signedIn) quietly(endLiveBox());
			opened();
			for (const listener of listeners) listener.remove();
		};
	}, [signedIn]);
}
