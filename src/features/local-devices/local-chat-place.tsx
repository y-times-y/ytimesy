import "./local-devices.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Laptop } from "lucide-react";
import { toast } from "sonner";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { localChatBranch } from "#/domain/local-route";
import { chatPlacementFn, moveChatToCloudFn } from "./local-devices.fn";
import { folderName } from "./local-folder-chip";

export function chatPlacementKey(sessionId: string | null) {
	return ["chat-placement", sessionId] as const;
}

/** Where an open chat runs; read only for a chat whose model ran locally. */
export function useChatPlacement(sessionId: string | null, enabled: boolean) {
	const read = useServerFn(chatPlacementFn);
	return useQuery({
		queryKey: chatPlacementKey(sessionId),
		queryFn: () => read({ data: { sessionId: sessionId ?? "" } }),
		enabled: enabled && Boolean(sessionId),
		staleTime: 30_000,
	});
}

/** The toast after "Move to cloud". */
export function movedToCloudToast(branch: string, hasCloudModel: boolean) {
	return hasCloudModel
		? `Now running in the cloud, on ${branch}. Next message uses a cloud model.`
		: `Now running in the cloud, on ${branch}. Choose a cloud model to continue.`;
}

/**
 * A local chat's place, above its composer: the folder it works in, and
 * "Move to cloud" (the app pushes its branch with the user's git, then the
 * next turn runs on a cloud machine).
 */
export function LocalChatPlace({
	sessionId,
	placement,
	local,
	onMoved,
	computerName,
}: {
	sessionId: string;
	placement: {
		readonly place: "device";
		readonly deviceId: string | null;
		readonly folder: string | null;
	};
	local: LocalChatsState | null;
	/** The computer the chat runs on, when it is not this one. */
	computerName?: string;
	/**
	 * The chat now runs in the cloud: the composer switches to a cloud model.
	 * Returns false when no cloud model is connected (the composer then asks
	 * to choose one).
	 */
	onMoved?: () => boolean | undefined;
}) {
	const queryClient = useQueryClient();
	const move = useServerFn(moveChatToCloudFn);
	const here = Boolean(
		local?.deviceId && local.deviceId === placement.deviceId,
	);
	const moving = useMutation({
		mutationFn: async () => {
			const bridge = desktopBridge()?.local;
			if (!bridge || !placement.folder)
				throw new Error("Open this chat on the computer it runs on.");
			const { branch } = await bridge.pushChatBranch({
				folder: placement.folder,
				sessionId,
			});
			return move({ data: { sessionId, branch } });
		},
		onSuccess: async () => {
			await queryClient.invalidateQueries({
				queryKey: chatPlacementKey(sessionId),
			});
			const hasCloudModel = onMoved?.() !== false;
			toast(movedToCloudToast(localChatBranch(sessionId), hasCloudModel));
		},
	});
	return (
		<div className="local-chat-place" data-kind="local-chat-place">
			<Laptop className="size-3.5" aria-hidden />
			<span title={placement.folder ?? undefined}>
				{here
					? "On this computer"
					: computerName
						? `On ${computerName}`
						: "On another computer"}
				{placement.folder ? ` · ${folderName(placement.folder)}` : ""}
			</span>
			{here ? (
				<button
					type="button"
					className="session-inline-action"
					disabled={moving.isPending}
					onClick={() => moving.mutate()}
				>
					{moving.isPending ? "Moving…" : "Move to cloud"}
				</button>
			) : null}
			{moving.error ? (
				<span role="alert" className="session-attachment-error">
					{moving.error.message}
				</span>
			) : null}
		</div>
	);
}
