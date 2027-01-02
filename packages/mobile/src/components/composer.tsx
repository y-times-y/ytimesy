import * as Clipboard from "expo-clipboard";
import * as Crypto from "expo-crypto";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect } from "expo-router";
import {
	ArrowUp,
	Camera,
	ChevronDown,
	ClipboardPaste,
	ImageIcon,
	Plus,
	Square,
	X,
} from "lucide-react-native";
import { type ComponentRef, useCallback, useRef } from "react";
import {
	ActivityIndicator,
	Alert,
	ScrollView,
	StyleSheet,
	TextInput,
	View,
} from "react-native";
import { useStore } from "zustand";
import { machineSize, machineSpecShort } from "#/domain/machine-size";
import type { SendBlocker } from "#/domain/send-blocked";
import { imagesRefusal } from "@/lib/images";
import { levelOf, markOf, sendBlocker } from "@/lib/models";
import { openSheet } from "@/lib/open-sheet";
import { color, radius, space, type } from "@/lib/theme";
import { isWaiting } from "@/lib/timeline";
import { column } from "@/lib/wide";
import {
	type ChatHandle,
	type PickedImage,
	useMachineSize,
} from "@/stores/chat";
import { MachineBox } from "./machine-box";
import { Mark } from "./marks";
import { showMenu } from "./menu";
import { Icon, IconButton, Press, Txt } from "./ui";
import { UpdateLine } from "./update-line";
import { WaitingTray } from "./waiting";

const BLOCKED: Record<SendBlocker, string> = {
	github: "Connect GitHub to send",
	no_model: "Connect an AI plan to send",
	claude_token: "Claude needs a new token to send",
};
const MOST_IMAGES = 6;
const PHOTO_QUALITY = 0.7;
/** A sheet that is closing takes the focus with it: ask again once it is gone. */
const SHEET_CLOSES_MS = 400;

function picked(
	assets: readonly ImagePicker.ImagePickerAsset[],
): PickedImage[] {
	return assets.flatMap((asset) => {
		if (!asset.base64) return [];
		const mediaType = asset.mimeType ?? "image/jpeg";
		const id = Crypto.randomUUID();
		return {
			id,
			uri: asset.uri,
			mediaType,
			base64: asset.base64,
			name:
				asset.fileName ??
				`photo-${id.slice(0, 6)}.${mediaType.split("/")[1] ?? "jpg"}`,
		};
	});
}

async function fromLibrary(room: number) {
	const result = await ImagePicker.launchImageLibraryAsync({
		mediaTypes: ["images"],
		allowsMultipleSelection: true,
		selectionLimit: room,
		quality: PHOTO_QUALITY,
		base64: true,
	});
	return picked(result.assets ?? []);
}

async function fromCamera() {
	const { granted } = await ImagePicker.requestCameraPermissionsAsync();
	if (!granted) {
		Alert.alert("Camera is off", "Allow the camera for ytimesy in Settings.");
		return [];
	}
	const result = await ImagePicker.launchCameraAsync({
		quality: PHOTO_QUALITY,
		base64: true,
	});
	return picked(result.assets ?? []);
}

async function fromClipboard(): Promise<PickedImage[]> {
	const image = await Clipboard.getImageAsync({ format: "png" });
	if (!image) return [];
	const id = Crypto.randomUUID();
	return [
		{
			id,
			name: `pasted-${id.slice(0, 6)}.png`,
			mediaType: "image/png",
			uri: image.data,
			base64: image.data.replace(/^data:[^,]*,/, ""),
		},
	];
}

export function Composer({
	chat,
	bottom,
	autoFocus,
}: {
	chat: ChatHandle;
	/** Space for the home indicator. */
	bottom: number;
	autoFocus?: boolean;
}) {
	const state = useStore(chat.store);
	const input = useRef<ComponentRef<typeof TextInput>>(null);
	const typing = useRef(autoFocus);
	useFocusEffect(
		useCallback(() => {
			if (!typing.current) return;
			const focus = setTimeout(() => {
				typing.current = false;
				input.current?.focus();
			}, SHEET_CLOSES_MS);
			return () => clearTimeout(focus);
		}, []),
	);
	const { draft, images, sending, stopping, projectId } = state;
	const running = state.turnStatus === "running";
	const model = chat.selectedModel();
	const machine = useMachineSize(chat);
	const level = levelOf(model, state.levelId);
	const mark = model
		? (state.sections.find(({ models }) =>
				models.some(({ id }) => id === model.id),
			)?.mark ?? markOf(model))
		: null;
	const blocked = sendBlocker({ ...state, model });
	const waiting = state.items.filter(isWaiting);
	const hasContent = draft.trim().length > 0 || images.length > 0;
	const ready = hasContent && !sending && !blocked && Boolean(model);

	const attach = async () => {
		const add = (pick: () => Promise<PickedImage[]>) => () =>
			pick()
				.then((picked) => {
					const refused = imagesRefusal([...images, ...picked]);
					if (refused) throw new Error(refused);
					chat.addImages(picked);
				})
				.catch((error: Error) =>
					Alert.alert("Could not attach", error.message),
				);
		const pasteable = await Clipboard.hasImageAsync().catch(() => false);
		showMenu({
			items: [
				{
					title: "Photo library",
					icon: ImageIcon,
					onPress: add(() => fromLibrary(MOST_IMAGES - images.length)),
				},
				{ title: "Take photo", icon: Camera, onPress: add(fromCamera) },
				...(pasteable
					? [
							{
								title: "Paste image",
								icon: ClipboardPaste,
								onPress: add(fromClipboard),
							},
						]
					: []),
			],
		});
	};

	return (
		<View
			style={[
				styles.dock,
				column,
				{ paddingBottom: Math.max(bottom, space.sm) },
			]}
		>
			{blocked ? (
				<Press
					onPress={() =>
						openSheet(blocked === "github" ? "/add-project" : "/plans")
					}
					style={styles.blocked}
					testID="send-blocked"
				>
					<Txt size="small" tone="link">
						{BLOCKED[blocked]}
					</Txt>
				</Press>
			) : null}
			<View>
				{/* One thing at a time sits on the message box: what waits comes first. */}
				{waiting.length || blocked ? null : <UpdateLine />}
				<WaitingTray chat={chat} items={waiting} />
				<View style={styles.box}>
					{images.length ? (
						<ScrollView
							contentContainerStyle={styles.images}
							horizontal
							keyboardShouldPersistTaps="always"
							showsHorizontalScrollIndicator={false}
						>
							{images.map((image) => (
								<View key={image.id}>
									<Image
										accessibilityLabel={image.name}
										source={image.uri}
										style={styles.image}
									/>
									<Press
										accessibilityLabel={`Remove ${image.name}`}
										hitSlop={10}
										onPress={() => chat.removeImage(image.id)}
										style={styles.remove}
									>
										<Icon of={X} size={12} tint={color.onPrimary} />
									</Press>
								</View>
							))}
						</ScrollView>
					) : null}
					<TextInput
						accessibilityLabel="Message"
						autoFocus={autoFocus}
						keyboardAppearance="dark"
						maxFontSizeMultiplier={1.6}
						multiline
						onChangeText={chat.setDraft}
						placeholder={running ? "Add a follow-up" : "Ask anything"}
						placeholderTextColor={color.muted}
						ref={input}
						selectionColor={color.link}
						style={styles.input}
						testID="composer-input"
						value={draft}
					/>
					<View style={styles.bar}>
						{/* A computer takes text only from here. */}
						{chat.place() ? null : (
							<IconButton
								disabled={images.length >= MOST_IMAGES}
								icon={Plus}
								label="Attach an image"
								onPress={attach}
								tint={color.secondary}
							/>
						)}
						<Press
							accessibilityLabel={`Model: ${model?.label ?? "none"}${level ? `, ${level.label}` : ""}`}
							onPress={() =>
								openSheet({
									pathname: "/models",
									params: { projectId, chatId: state.sessionId ?? "" },
								})
							}
							style={styles.model}
							testID="model-button"
						>
							{mark ? (
								<Mark of={mark} size={14} tint={color.secondary} />
							) : null}
							<Txt
								numberOfLines={1}
								size="small"
								style={styles.name}
								tone="secondary"
							>
								{model?.label ?? (state.modelsRead ? "Choose a model" : "")}
							</Txt>
							{level ? (
								<Txt numberOfLines={1} size="small" tone="muted">
									{level.label}
								</Txt>
							) : null}
							<Icon of={ChevronDown} size={13} tint={color.muted} />
						</Press>
						{machine ? (
							<Press
								accessibilityLabel={`Machine size: ${machineSize(machine).name}, ${machineSpecShort(machine)}`}
								onPress={() =>
									openSheet({
										pathname: "/machine",
										params: { projectId, chatId: state.sessionId ?? "" },
									})
								}
								style={styles.machine}
								testID="machine-button"
							>
								<MachineBox close of={machine} size={18} />
								<Txt numberOfLines={1} size="small" tone="secondary">
									{machineSize(machine).memory / 1024} GB
								</Txt>
								<Icon of={ChevronDown} size={13} tint={color.muted} />
							</Press>
						) : null}
						<View style={styles.spring} />
						{running && !hasContent ? (
							<Press
								accessibilityLabel="Stop"
								disabled={stopping}
								hitSlop={8}
								onPress={chat.stop}
								sink={0.9}
								style={styles.send}
								testID="stop-button"
							>
								{stopping ? (
									<ActivityIndicator color={color.onPrimary} size="small" />
								) : (
									<Square
										color={color.onPrimary}
										fill={color.onPrimary}
										size={13}
									/>
								)}
							</Press>
						) : (
							<Press
								accessibilityLabel={running ? "Queue message" : "Send"}
								disabled={!ready}
								hitSlop={8}
								onPress={chat.sendDraft}
								sink={0.9}
								style={styles.send}
								testID="send-button"
							>
								<ArrowUp color={color.onPrimary} size={19} strokeWidth={2.25} />
							</Press>
						)}
					</View>
				</View>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	dock: {
		backgroundColor: color.background,
		gap: space.sm,
		paddingHorizontal: space.md,
		paddingTop: space.xs,
	},
	blocked: { alignItems: "center", paddingVertical: space.xs },
	box: {
		backgroundColor: color.raised,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: 24,
		borderWidth: 1,
	},
	images: { gap: space.sm, padding: space.md, paddingBottom: 0 },
	image: { borderRadius: radius.sm + 2, height: 60, width: 60 },
	remove: {
		alignItems: "center",
		backgroundColor: color.primary,
		borderRadius: 10,
		height: 20,
		justifyContent: "center",
		position: "absolute",
		right: -5,
		top: -5,
		width: 20,
	},
	input: {
		color: color.text,
		fontSize: type.body.fontSize,
		lineHeight: 22,
		maxHeight: 168,
		minHeight: 46,
		paddingBottom: space.xs,
		paddingHorizontal: space.lg,
		paddingTop: 13,
		textAlignVertical: "top",
	},
	bar: {
		alignItems: "center",
		flexDirection: "row",
		gap: 2,
		paddingBottom: space.sm - 1,
		paddingHorizontal: space.sm - 1,
	},
	model: {
		alignItems: "center",
		flexDirection: "row",
		flexShrink: 1,
		gap: 5,
		minHeight: 36,
		paddingHorizontal: space.xs,
	},
	machine: {
		alignItems: "center",
		flexDirection: "row",
		gap: 5,
		minHeight: 36,
		paddingHorizontal: space.xs,
	},
	name: { flexShrink: 1 },
	spring: { flex: 1 },
	send: {
		alignItems: "center",
		backgroundColor: color.primary,
		borderRadius: 17,
		height: 34,
		justifyContent: "center",
		width: 34,
	},
});
