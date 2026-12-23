import "./local-devices.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	type ChatPlacementRead,
	type ChatPlaceView,
	chatPlaceToggleView,
	chatRunsHere,
	computerChatPlacement,
	hereDeviceOf,
	type PlaceTarget,
	realChatFolder,
} from "#/domain/chat-place-toggle";
import { isOpaqueFolderId } from "#/domain/content-home";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { desktopErrorView } from "#/domain/desktop-errors";
import type { ListedComputer } from "#/domain/local-capabilities";
import { localChats } from "#/domain/local-first-active";
import { MOVE_ASKED_TOAST } from "#/domain/move-to-cloud";
import {
	IMPORT_REREAD_MS,
	LOCAL_ENTRIES_CHANGED,
	useLocalChatEntries,
} from "../sessions/local-titles";
import {
	COMPUTER_CHAT_NOTED,
	computerChatDeviceId,
	readLocalChatEntries,
	resolveLocalFolder,
} from "../sessions/session-source";
import { trailingThrottle } from "../sessions/trailing-throttle";
import {
	chooseChatFolderAgain,
	ensureChatFolder,
} from "./chat-folder-recovery";
import { ChatPlaceToggle } from "./chat-place-toggle";
import { chatPlacementFn, moveChatToComputerFn } from "./local-devices.fn";
import { folderLabelFor, folderName } from "./local-folder-chip";
import { useLocalChats } from "./use-local-chats";

export function chatPlacementKey(sessionId: string | null) {
	return ["chat-placement", sessionId] as const;
}

/**
 * Where an open chat runs; read for any existing chat once local chats are on.
 *
 * A chat only this computer's store holds has no row on the server, whose
 * answer is then its default (Cloud). The place is read again whenever the
 * store's list changes under the page (an import's progress, a hide, a rename)
 * and when the page learns which computer holds a chat; and a Cloud answer
 * never stands for a chat the sidebar lists as a row on this computer: both
 * read `chatRunsHere` against the same list.
 */
export function useChatPlacement(sessionId: string | null, enabled: boolean) {
	const queryClient = useQueryClient();
	const query = useChatPlacementRead(sessionId, enabled);
	const entries = useLocalChatEntries();
	const local = useLocalChats();
	useEffect(() => {
		if (!sessionId) return;
		const again = () =>
			void queryClient.invalidateQueries({
				queryKey: chatPlacementKey(sessionId),
			});
		const noted = (event: Event) => {
			const detail = (event as CustomEvent<{ chatId?: string }>).detail;
			if (detail?.chatId === sessionId) again();
		};
		window.addEventListener(LOCAL_ENTRIES_CHANGED, again);
		window.addEventListener(COMPUTER_CHAT_NOTED, noted);
		// An import reports often: its progress reads the place again at most this often.
		const progressed = trailingThrottle(again, IMPORT_REREAD_MS);
		const stopProgress =
			desktopBridge()?.local?.agentSessions?.onImportProgress?.(progressed);
		return () => {
			window.removeEventListener(LOCAL_ENTRIES_CHANGED, again);
			window.removeEventListener(COMPUTER_CHAT_NOTED, noted);
			progressed.cancel();
			stopProgress?.();
		};
	}, [sessionId, queryClient]);
	const held = entries?.find((entry) => entry.id === sessionId);
	const hereDeviceId = hereDeviceOf(local);
	const data = useMemo(
		() =>
			query.data ? chatRunsHere(query.data, held, hereDeviceId) : query.data,
		[query.data, held, hereDeviceId],
	);
	return data === query.data ? query : { ...query, data };
}

function useChatPlacementRead(sessionId: string | null, enabled: boolean) {
	const read = useServerFn(chatPlacementFn);
	return useQuery({
		queryKey: chatPlacementKey(sessionId),
		queryFn: async (): Promise<ChatPlacementRead> => {
			// A browser's chat that a computer's own list named: it is on that computer.
			const named = computerChatDeviceId(sessionId);
			if (named) return computerChatPlacement({ place: "cloud" }, named);
			const placement = await read({ data: { sessionId: sessionId ?? "" } });
			// The server holds an opaque id for a chat's folder; this computer knows the real one.
			if (placement.place === "device" && isOpaqueFolderId(placement.folder)) {
				const resolved = await resolveLocalFolder(placement.folder as string);
				// A folder no longer picked (or picked under another spelling) does not
				// resolve from the id: the app's own record of the chat has its path.
				const recorded = isOpaqueFolderId(resolved)
					? (await readLocalChatEntries())?.find(
							(entry) => entry.id === sessionId,
						)?.folder
					: undefined;
				return { ...placement, folder: realChatFolder(resolved, recorded) };
			}
			// A chat the import made has no server row: it runs on this computer.
			if (placement.place === "cloud" && desktopBridge()?.local) {
				const [entries, state] = await Promise.all([
					readLocalChatEntries(),
					desktopBridge()
						?.local?.status()
						.catch(() => null),
				]);
				return chatRunsHere(
					placement,
					entries?.find((entry) => entry.id === sessionId),
					hereDeviceOf(state),
				);
			}
			return placement;
		},
		enabled: enabled && Boolean(sessionId),
		staleTime: 30_000,
	});
}

/** The toast after a chat moves to a computer. */
export function movedToComputerToast(computer: string, hasLocalModel: boolean) {
	return hasLocalModel
		? `Now running on ${computer}. Next message uses a model on that computer.`
		: `Now running on ${computer}. Choose a model on that computer to continue.`;
}

/** This computer's old copy held something the cloud did not (move-to-computer.ts). */
const KEPT_ASIDE_TOAST =
	"This computer's older copy had more in it. It is kept as its own chat.";

/**
 * An open chat's place, above its composer: a toggle between this computer
 * and the cloud (chat-place-toggle.tsx). To the cloud: the chat is asked to
 * move itself (the agent's move_to_cloud: plan, the person's yes, the
 * computer's own confirmation); nothing is pushed from here. To a computer: the chat's branch comes from GitHub into a
 * worktree there (the app now when it is this computer, else the computer's
 * runner before the next turn), then the next turn runs there.
 */
export function ChatPlace({
	sessionId,
	placement,
	serverEnabled,
	localOnly,
	devices,
	local,
	repository,
	busy,
	cloudBranch,
	onAskAgentToMove,
	onMovedToComputer,
}: {
	sessionId: string;
	placement:
		| { readonly place: "cloud" }
		| {
				readonly place: "device";
				readonly deviceId: string | null;
				readonly folder: string | null;
		  };
	serverEnabled: boolean | undefined;
	/** The person's chats stay on their computer (the server lists no folder). */
	localOnly?: boolean | undefined;
	/** The user's computers as the server lists them. */
	devices: readonly ListedComputer[];
	local: LocalChatsState | null;
	/** The chat's project repository, `owner/name`. */
	repository: string | null;
	/** A turn is running or queued. */
	busy: boolean;
	/** The branch the chat's cloud work is pushed on, when known. */
	cloudBranch: string | null;
	/**
	 * Sends the chat the request to move to the cloud: the agent shows the
	 * plan, the person says yes, the computer asks for its own confirmation,
	 * and only then is anything pushed, uploaded or flipped.
	 */
	onAskAgentToMove?: () => void;
	/** The chat now runs on a computer: the composer switches to its model. Returns false when it has none. */
	onMovedToComputer?: (deviceId: string) => boolean | undefined;
}) {
	const queryClient = useQueryClient();
	const toComputer = useServerFn(moveChatToComputerFn);
	const chatDeviceId = placement.place === "device" ? placement.deviceId : null;
	// The app's own folders, for a chat whose person's folders the server is not told.
	const hereFolders = useQuery({
		queryKey: ["return-folders"],
		queryFn: async () => (await localChats()?.returnFolders?.()) ?? null,
		// Before the move too, so the way back is known when the toggle says Cloud.
		enabled: localOnly === true,
		staleTime: 30_000,
	});
	const view: ChatPlaceView = chatPlaceToggleView({
		hereFolders: hereFolders.isPending ? null : (hereFolders.data ?? undefined),
		serverEnabled,
		place: placement.place,
		busy,
		repository,
		devices,
		localOnly,
		hereDeviceId: local?.paired ? local.deviceId : null,
		chatDeviceId,
		canPushFromHere: Boolean(desktopBridge()?.local),
	});
	const moving = useMutation({
		mutationFn: async (option: "cloud" | PlaceTarget) => {
			if (option === "cloud") {
				if (placement.place !== "device")
					throw new Error("This chat already runs in the cloud.");
				// The agent plans first and the person approves (move_to_cloud):
				// nothing is pushed or flipped from here.
				if (!onAskAgentToMove)
					throw new Error("Open this chat on the computer it runs on.");
				onAskAgentToMove();
				return option;
			}
			// A local-only user's chat has no server record to flip: the app reads the
			// cloud chat, brings its branch and writes it here whole, and only then the
			// cloud lets it go. An older app asks for a delete instead: never that one.
			const chats = localChats();
			if (option.here && localOnly) {
				const bridge = desktopBridge()?.local;
				if (!chats?.moveToComputer || !chats.returnFolders || !bridge)
					throw new Error("Update the ytimesy app to move this chat here.");
				await ensureChatFolder(bridge, option.folder, sessionId);
				const moved = await chats.moveToComputer({
					chatId: sessionId,
					folder: option.folder,
				});
				if (!moved.ok) throw new Error(moved.message);
				if (moved.keptAside) toast(KEPT_ASIDE_TOAST);
				await queryClient.invalidateQueries({ queryKey: ["agent-sessions"] });
				return option;
			}
			// To a computer. When it is this one, the app makes the worktree
			// first, so a branch that cannot be fetched stops the move before
			// anything changes; for another computer its runner does it before
			// the chat's next turn.
			const bridge = desktopBridge()?.local;
			const adopt =
				option.here && cloudBranch ? bridge?.adoptCloudBranch : undefined;
			if (adopt && cloudBranch && bridge) {
				await ensureChatFolder(bridge, option.folder, sessionId);
				await adopt.call(bridge, {
					folder: option.folder,
					sessionId,
					branch: cloudBranch,
				});
			}
			await toComputer({
				data: {
					sessionId,
					deviceId: option.deviceId,
					folder: option.folder,
					...(adopt ? { adopted: true } : {}),
				},
			});
			return option;
		},
		onSuccess: async (option) => {
			if (option === "cloud") {
				toast(MOVE_ASKED_TOAST);
				return;
			}
			// Private from now on: the placement is known before the refetch.
			queryClient.setQueryData(chatPlacementKey(sessionId), {
				place: "device" as const,
				deviceId: option.deviceId,
				folder: option.folder,
				...(localOnly && option.here ? { localOnly: true as const } : {}),
			});
			const hasLocalModel = onMovedToComputer?.(option.deviceId) !== false;
			toast(movedToComputerToast(option.deviceName, hasLocalModel));
			await queryClient.invalidateQueries({
				queryKey: chatPlacementKey(sessionId),
			});
		},
	});
	const [refusal, setRefusal] = useState<string | null>(null);
	const [choosing, setChoosing] = useState(false);
	const failure = moving.error ? desktopErrorView(moving.error) : null;
	// Choose the chat's folder again, then run the same move again by itself.
	async function chooseFolder() {
		const folder =
			moving.variables && moving.variables !== "cloud"
				? moving.variables.folder
				: placement.place === "device"
					? placement.folder
					: null;
		const local = desktopBridge()?.local;
		const again = moving.variables;
		if (!local || !folder || !again) return;
		setChoosing(true);
		setRefusal(null);
		const result = await chooseChatFolderAgain(local, { folder, repository });
		setChoosing(false);
		if (result.done) moving.mutate(again);
		else setRefusal(result.message);
	}
	if (!view.show) return null;
	const computerName =
		view.active === "device" &&
		chatDeviceId &&
		chatDeviceId !== hereDeviceOf(local)
			? devices.find((device) => device.id === chatDeviceId)?.name
			: undefined;
	return (
		<ChatPlaceToggle
			view={view}
			pending={
				moving.isPending
					? moving.variables === "cloud"
						? "cloud"
						: "device"
					: null
			}
			error={refusal ?? failure?.message ?? null}
			{...(failure?.action === "choose-folder"
				? {
						errorAction: {
							label: "Choose folder",
							busy: choosing || moving.isPending,
							run: () => void chooseFolder(),
						},
					}
				: {})}
			{...(computerName ? { computerName } : {})}
			{...(placement.place === "device" && placement.folder
				? {
						// A local-only computer's folder is an opaque id here: its own list names it.
						folderLabel:
							folderLabelFor(
								devices.flatMap((device) => device.capabilities?.folders ?? []),
								placement.folder,
							) ?? folderName(placement.folder),
					}
				: {})}
			onSelect={(option) => {
				setRefusal(null);
				moving.mutate(option);
			}}
		/>
	);
}
