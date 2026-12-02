import "./local-devices.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
	type ChatPlaceView,
	chatPlaceToggleView,
	type PlaceTarget,
} from "#/domain/chat-place-toggle";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import type { ListedComputer } from "#/domain/local-capabilities";
import { localChatBranch } from "#/domain/local-route";
import { ChatPlaceToggle } from "./chat-place-toggle";
import {
	chatPlacementFn,
	moveChatToCloudFn,
	moveChatToComputerFn,
	moveYSquaredToCloudFn,
	moveYSquaredToComputerFn,
} from "./local-devices.fn";
import { folderName } from "./local-folder-chip";

export function chatPlacementKey(sessionId: string | null) {
	return ["chat-placement", sessionId] as const;
}

/** Where an open chat runs; read for any existing chat once local chats are on. */
export function useChatPlacement(sessionId: string | null, enabled: boolean) {
	const read = useServerFn(chatPlacementFn);
	return useQuery({
		queryKey: chatPlacementKey(sessionId),
		queryFn: () => read({ data: { sessionId: sessionId ?? "" } }),
		enabled: enabled && Boolean(sessionId),
		staleTime: 30_000,
	});
}

/** The toast after a chat moves to the cloud. */
export function movedToCloudToast(branch: string, hasCloudModel: boolean) {
	return hasCloudModel
		? `Now running in the cloud, on ${branch}. Next message uses a cloud model.`
		: `Now running in the cloud, on ${branch}. Choose a cloud model to continue.`;
}

/** The toast after a chat moves to a computer. */
export function movedToComputerToast(computer: string, hasLocalModel: boolean) {
	return hasLocalModel
		? `Now running on ${computer}. Next message uses a model on that computer.`
		: `Now running on ${computer}. Choose a model on that computer to continue.`;
}

/**
 * An open chat's place, above its composer: a toggle between this computer
 * and the cloud (chat-place-toggle.tsx). To the cloud: the app pushes the
 * chat's branch with the user's git, then the next turn runs on a cloud
 * machine. To a computer: the chat's branch comes from GitHub into a
 * worktree there (the app now when it is this computer, else the computer's
 * runner before the next turn), then the next turn runs there.
 */
export function ChatPlace({
	sessionId,
	placement,
	serverEnabled,
	devices,
	local,
	repository,
	busy,
	cloudBranch,
	onMovedToCloud,
	onMovedToComputer,
	ySquared,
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
	 * The chat now runs in the cloud: the composer switches to a cloud model.
	 * Returns false when no cloud model is connected (the composer then asks
	 * to choose one).
	 */
	onMovedToCloud?: () => boolean | undefined;
	/** The chat now runs on a computer: the composer switches to its model. Returns false when it has none. */
	onMovedToComputer?: (deviceId: string) => boolean | undefined;
	/**
	 * This is the project's Super agent (Y²): it moves with the project's own
	 * calls, needs no pushed branch, and comes back to the cloud as a fresh chat.
	 */
	ySquared?: {
		readonly projectId: string;
		/** The model Y² runs on at that computer ("" when it offers none). */
		readonly modelFor: (deviceId: string) => string;
		/** Y² in the cloud is a new chat: open it. */
		readonly onReplaced?: (id: string) => void;
	};
}) {
	const queryClient = useQueryClient();
	const toCloud = useServerFn(moveChatToCloudFn);
	const toComputer = useServerFn(moveChatToComputerFn);
	const yToCloud = useServerFn(moveYSquaredToCloudFn);
	const yToComputer = useServerFn(moveYSquaredToComputerFn);
	const chatDeviceId = placement.place === "device" ? placement.deviceId : null;
	const view: ChatPlaceView = chatPlaceToggleView({
		serverEnabled,
		place: placement.place,
		busy,
		repository,
		devices,
		// Y² pushes nothing: it can come back to the cloud from any window.
		hereDeviceId: ySquared
			? chatDeviceId
			: local?.paired
				? local.deviceId
				: null,
		chatDeviceId,
		canPushFromHere: ySquared ? true : Boolean(desktopBridge()?.local),
	});
	const moving = useMutation({
		mutationFn: async (option: "cloud" | PlaceTarget) => {
			if (ySquared) {
				if (option === "cloud") {
					const moved = await yToCloud({
						data: { projectId: ySquared.projectId },
					});
					if (moved.id) ySquared.onReplaced?.(moved.id);
					return option;
				}
				const modelId = ySquared.modelFor(option.deviceId);
				if (!modelId)
					throw new Error("That computer has no model to run this on.");
				await yToComputer({
					data: {
						projectId: ySquared.projectId,
						deviceId: option.deviceId,
						folder: option.folder,
						modelId,
					},
				});
				return option;
			}
			if (option === "cloud") {
				if (placement.place !== "device")
					throw new Error("This chat already runs in the cloud.");
				const bridge = desktopBridge()?.local;
				if (!bridge || !placement.folder)
					throw new Error("Open this chat on the computer it runs on.");
				const { branch } = await bridge.pushChatBranch({
					folder: placement.folder,
					sessionId,
				});
				await toCloud({ data: { sessionId, branch } });
				return option;
			}
			// To a computer. When it is this one, the app makes the worktree
			// first, so a branch that cannot be fetched stops the move before
			// anything changes; for another computer its runner does it before
			// the chat's next turn.
			const bridge = desktopBridge()?.local;
			const adopt =
				option.here && cloudBranch ? bridge?.adoptCloudBranch : undefined;
			if (adopt && cloudBranch)
				await adopt.call(bridge, {
					folder: option.folder,
					sessionId,
					branch: cloudBranch,
				});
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
			if (ySquared) {
				await queryClient.invalidateQueries({
					queryKey: chatPlacementKey(sessionId),
				});
				if (option === "cloud") {
					toast("Y² now runs in the cloud, as a new chat.");
					return;
				}
				queryClient.setQueryData(chatPlacementKey(sessionId), {
					place: "device" as const,
					deviceId: option.deviceId,
					folder: option.folder,
				});
				const hasLocalModel = onMovedToComputer?.(option.deviceId) !== false;
				toast(
					hasLocalModel
						? `Y² now runs on ${option.deviceName}.`
						: `Y² now runs on ${option.deviceName}. Choose a model on that computer.`,
				);
				return;
			}
			if (option === "cloud") {
				await queryClient.invalidateQueries({
					queryKey: chatPlacementKey(sessionId),
				});
				const hasCloudModel = onMovedToCloud?.() !== false;
				toast(movedToCloudToast(localChatBranch(sessionId), hasCloudModel));
				return;
			}
			// Private from now on: the placement is known before the refetch.
			queryClient.setQueryData(chatPlacementKey(sessionId), {
				place: "device" as const,
				deviceId: option.deviceId,
				folder: option.folder,
			});
			const hasLocalModel = onMovedToComputer?.(option.deviceId) !== false;
			toast(movedToComputerToast(option.deviceName, hasLocalModel));
			await queryClient.invalidateQueries({
				queryKey: chatPlacementKey(sessionId),
			});
		},
	});
	if (!view.show) return null;
	const computerName =
		view.active === "device" && chatDeviceId && chatDeviceId !== local?.deviceId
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
			error={moving.error?.message ?? null}
			{...(computerName ? { computerName } : {})}
			{...(placement.place === "device" && placement.folder
				? { folderLabel: folderName(placement.folder) }
				: {})}
			onSelect={(option) => moving.mutate(option)}
		/>
	);
}
