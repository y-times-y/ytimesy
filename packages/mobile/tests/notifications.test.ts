import { beforeEach, expect, test, vi } from "vitest";

const phone = vi.hoisted(() => ({
	answer: { status: "denied", granted: false, canAskAgain: true },
	asked: 0,
	dismissed: [] as string[],
	next: { status: "granted", granted: true, canAskAgain: true },
	stored: new Map<string, unknown>(),
}));

vi.mock("expo-constants", () => ({
	default: { expoConfig: { extra: { eas: { projectId: "project" } } } },
}));
vi.mock("expo-notifications", () => ({
	getPermissionsAsync: async () => phone.answer,
	requestPermissionsAsync: async () => {
		phone.asked += 1;
		phone.answer = phone.next;
		return phone.answer;
	},
	dismissNotificationAsync: async (id: string) => phone.dismissed.push(id),
	getExpoPushTokenAsync: async () => ({ data: "ExponentPushToken[x]" }),
}));
vi.mock("expo-router", () => ({ router: {} }));
vi.mock("react-native", () => ({
	AppState: {},
	Linking: {},
	Platform: { OS: "android" },
}));
vi.mock("@/lib/api", () => ({ putJson: vi.fn(async () => undefined) }));
vi.mock("@/lib/config", () => ({ PUSH_TOKEN: null }));
vi.mock("@/lib/storage", () => ({
	readStored: (key: string) => phone.stored.get(key) ?? null,
	writeStored: (key: string, value: unknown) => phone.stored.set(key, value),
}));
vi.mock("@/stores/app", () => ({
	refresh: vi.fn(),
	useApp: { getState: () => ({ signedIn: true }) },
}));
vi.mock("@/stores/live-box", () => ({
	HAS_LIVE_BOX: false,
	endLiveBox: async () => undefined,
	keepLiveBox: () => null,
	liveBoxToken: () => null,
}));
vi.mock("@/stores/here", () => ({ openChat: vi.fn(), useHere: {} }));

/** The app as it starts: what is kept stays, what is in memory goes. */
async function start() {
	vi.resetModules();
	const store = await import("@/stores/notifications");
	const { putJson } = await import("@/lib/api");
	await store.readPermission();
	return { ...store, putJson: vi.mocked(putJson) };
}
const settle = () => new Promise((done) => setTimeout(done, 5));

beforeEach(() => {
	phone.asked = 0;
	phone.stored.clear();
	phone.answer = { status: "denied", granted: false, canAskAgain: true };
	phone.next = { status: "granted", granted: true, canAskAgain: true };
});

test("a new Android phone, which says denied before it was ever asked, is asked", async () => {
	const { offerNotifications, putJson, useNotifications } = await start();
	offerNotifications();
	await settle();
	expect(phone.asked).toBe(1);
	expect(useNotifications.getState().allowed).toBe(true);
	expect(putJson).toHaveBeenCalledWith(
		expect.any(String),
		expect.objectContaining({ token: "ExponentPushToken[x]" }),
	);
});

test("a no is kept: not asked again by the next message, nor the next start", async () => {
	phone.next = { status: "denied", granted: false, canAskAgain: true };
	const first = await start();
	first.offerNotifications();
	await settle();
	first.offerNotifications();
	await settle();
	const second = await start();
	second.offerNotifications();
	await settle();
	expect(phone.asked).toBe(1);
	expect(second.useNotifications.getState().allowed).toBe(false);
});

test("a phone that refused for good is not asked", async () => {
	phone.answer = { status: "denied", granted: false, canAskAgain: false };
	const { offerNotifications } = await start();
	offerNotifications();
	await settle();
	expect(phone.asked).toBe(0);
});

test("a phone that allows them is not asked", async () => {
	phone.answer = { status: "granted", granted: true, canAskAgain: true };
	const { offerNotifications, useNotifications } = await start();
	offerNotifications();
	await settle();
	expect(phone.asked).toBe(0);
	expect(useNotifications.getState().allowed).toBe(true);
});

test("an Android phone is shown the agents at work, until that is turned off", async () => {
	phone.answer = phone.next;
	const { allowNotifications, putJson, setNotifications } = await start();
	await allowNotifications();
	expect(putJson).toHaveBeenLastCalledWith(
		expect.any(String),
		expect.objectContaining({ working: true }),
	);
	await setNotifications({ working: false });
	expect(putJson).toHaveBeenLastCalledWith(
		expect.any(String),
		expect.objectContaining({ needsYou: true, working: false }),
	);
	expect(phone.dismissed).toEqual(["agents"]);
});
