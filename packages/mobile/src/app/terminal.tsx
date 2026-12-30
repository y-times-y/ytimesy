import * as Clipboard from "expo-clipboard";
import {
	router,
	Stack,
	useLocalSearchParams,
	useNavigation,
} from "expo-router";
import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	ClipboardPaste,
	type LucideIcon,
	X,
} from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	AppState,
	Platform,
	ScrollView,
	StyleSheet,
	TextInput,
	type TextInputInstance,
	View,
} from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import WebView, { type WebViewMessageEvent } from "react-native-webview";
import {
	Button,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Txt,
} from "@/components/ui";
import { TERMINAL_PAGE } from "@/generated/terminal-page";
import { haptic } from "@/lib/haptics";
import { openTerminal, type TerminalSize } from "@/lib/terminal";
import { base64Of, typedKeys, withControl } from "@/lib/terminal-keys";
import { color, mono, radius, space } from "@/lib/theme";

type FromPage =
	| ({ readonly type: "ready" | "size" } & TerminalSize)
	| { readonly type: "data"; readonly data: string }
	| { readonly type: "tap" };

/** What a phone's keyboard has no key for. */
const KEYS: readonly { title: string; send: string }[] = [
	{ title: "Esc", send: "\x1b" },
	{ title: "Tab", send: "\t" },
	{ title: "^C", send: "\x03" },
];
const ARROWS: readonly { title: string; icon: LucideIcon; letter: string }[] = [
	{ title: "Up", icon: ArrowUp, letter: "A" },
	{ title: "Down", icon: ArrowDown, letter: "B" },
	{ title: "Left", icon: ArrowLeft, letter: "D" },
	{ title: "Right", icon: ArrowRight, letter: "C" },
];

/** A shell on the thread's own machine. */
export default function TerminalScreen() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
	}>();
	const insets = useSafeAreaInsets();
	const page = useRef<WebView<object>>(null);
	const field = useRef<TextInputInstance>(null);
	/**
	 * What the field held when it was last read, all of it already sent. It is
	 * never emptied: Android may keep the text, and it would be sent again.
	 */
	const typed = useRef("");
	const shell = useRef<ReturnType<typeof openTerminal> | null>(null);
	const size = useRef<TerminalSize | null>(null);
	const [live, setLive] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [control, setControl] = useState(false);
	/** A machine that is awake answers sooner than this. */
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		setSlow(false);
		if (live || error) return;
		const wait = setTimeout(() => setSlow(true), 2_000);
		return () => clearTimeout(wait);
	}, [live, error]);

	const tell = useCallback((script: string) => {
		page.current?.injectJavaScript(`${script};true`);
	}, []);
	const connect = useCallback(() => {
		if (!size.current) return;
		shell.current?.close();
		setError(null);
		setLive(false);
		shell.current = openTerminal(
			{ projectId, sessionId: chatId },
			size.current,
			{
				live: () => {
					tell("terminal.reset()");
					setLive(true);
				},
				output: (bytes) => tell(`terminal.write("${base64Of(bytes)}")`),
				closed: (message) => {
					setLive(false);
					setError(message);
				},
			},
		);
	}, [projectId, chatId, tell]);
	useEffect(() => () => shell.current?.close(), []);
	// Once the screen is still: a keyboard asked for on the way in is lost.
	const navigation = useNavigation();
	useEffect(
		() =>
			navigation.addListener("transitionEnd" as never, () =>
				field.current?.focus(),
			),
		[navigation],
	);
	// The system drops a phone's connections while the app is away.
	const failed = useRef(false);
	failed.current = error !== null;
	useEffect(() => {
		const change = AppState.addEventListener("change", (next) => {
			if (next === "active" && failed.current) connect();
		});
		return () => change.remove();
	}, [connect]);

	const heard = ({ nativeEvent }: WebViewMessageEvent) => {
		const said = JSON.parse(nativeEvent.data) as FromPage;
		if (said.type === "tap") return field.current?.focus();
		if (said.type === "data") return shell.current?.send(said.data);
		size.current = { cols: said.cols, rows: said.rows };
		if (said.type === "ready") connect();
		else shell.current?.resize(size.current);
	};

	const press = (keys: string) => {
		haptic("tap");
		shell.current?.send(keys);
	};
	const onChangeText = (text: string) => {
		const keys = typedKeys(typed.current, text);
		if (!keys) return;
		typed.current = text;
		if (control && keys.length === 1) {
			setControl(false);
			return shell.current?.send(withControl(keys));
		}
		shell.current?.send(keys);
	};

	const keyboard = useReanimatedKeyboardAnimation();
	const aboveKeyboard = useAnimatedStyle(() => ({
		paddingBottom: Math.max(-keyboard.height.value, insets.bottom),
	}));
	return (
		<Animated.View
			style={[styles.screen, aboveKeyboard]}
			testID="terminal-screen"
		>
			<Stack.Screen
				options={{
					headerLeft:
						Platform.OS === "ios"
							? () => (
									<IconButton icon={X} label="Close" onPress={router.back} />
								)
							: undefined,
				}}
			/>
			<View style={styles.grow}>
				<WebView<object>
					bounces={false}
					hideKeyboardAccessoryView
					onContentProcessDidTerminate={() => page.current?.reload()}
					onMessage={heard}
					// The page is the app's own; nothing in it goes anywhere.
					onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
					originWhitelist={["about:*"]}
					overScrollMode="never"
					ref={page}
					scrollEnabled={false}
					source={{ html: TERMINAL_PAGE, baseUrl: "about:blank" }}
					style={styles.page}
					testID="terminal-page"
				/>
				{live ? null : (
					<View style={styles.notice}>
						{error ? (
							<View style={styles.failed}>
								<ErrorNote message={error} />
								<Button onPress={connect} title="Connect again" />
							</View>
						) : (
							<Loading note={slow ? "Starting the machine" : undefined} />
						)}
					</View>
				)}
			</View>
			<TextInput
				accessibilityLabel="Terminal input"
				autoCapitalize="none"
				autoComplete="off"
				autoCorrect={false}
				caretHidden
				importantForAutofill="no"
				keyboardAppearance="dark"
				// The one Android keyboard that sends keys as they are pressed.
				keyboardType={
					Platform.OS === "android" ? "visible-password" : "ascii-capable"
				}
				// Android closes a one-line field's keyboard at Enter. With more
				// lines, Enter is a new line in the text, and is sent as one.
				multiline={Platform.OS === "android"}
				onChangeText={onChangeText}
				onKeyPress={({ nativeEvent: { key } }) => {
					// Nothing left in the field to delete; there is on the line.
					if (key === "Backspace" && !typed.current)
						shell.current?.send("\x7f");
				}}
				onSubmitEditing={() => {
					shell.current?.send("\r");
				}}
				ref={field}
				smartInsertDelete={false}
				spellCheck={false}
				style={styles.field}
				submitBehavior={Platform.OS === "android" ? "newline" : "submit"}
				testID="terminal-input"
			/>
			<ScrollView
				contentContainerStyle={styles.keys}
				horizontal
				keyboardShouldPersistTaps="always"
				showsHorizontalScrollIndicator={false}
				style={styles.bar}
			>
				<Press
					accessibilityState={{ selected: control }}
					onPress={() => {
						haptic("tap");
						setControl(!control);
						field.current?.focus();
					}}
					style={[styles.key, control && styles.keyOn]}
				>
					<Txt size="small" style={styles.mono}>
						Ctrl
					</Txt>
				</Press>
				{KEYS.map(({ title, send }) => (
					<Press
						accessibilityLabel={title === "^C" ? "Control C" : title}
						key={title}
						onPress={() => press(send)}
						style={styles.key}
					>
						<Txt size="small" style={styles.mono}>
							{title}
						</Txt>
					</Press>
				))}
				{ARROWS.map(({ title, icon, letter }) => (
					<Press
						accessibilityLabel={title}
						key={title}
						onPress={() => {
							haptic("tap");
							tell(`terminal.arrow("${letter}")`);
						}}
						style={styles.key}
					>
						<Icon of={icon} size={16} tint={color.text} />
					</Press>
				))}
				<Press
					accessibilityLabel="Paste"
					onPress={async () => {
						const text = await Clipboard.getStringAsync();
						if (!text) return;
						haptic("tap");
						tell(`terminal.paste(${JSON.stringify(text)})`);
					}}
					style={styles.key}
				>
					<Icon of={ClipboardPaste} size={16} tint={color.text} />
				</Press>
			</ScrollView>
		</Animated.View>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	grow: { flex: 1 },
	page: { backgroundColor: color.background, flex: 1 },
	notice: {
		backgroundColor: color.background,
		bottom: 0,
		left: 0,
		position: "absolute",
		right: 0,
		top: 0,
	},
	failed: { gap: space.md, padding: space.lg },
	mono: { fontFamily: mono },
	// Seen by nobody, but there: the system gives a hidden field no keyboard.
	field: {
		bottom: 0,
		color: "transparent",
		height: 2,
		left: 0,
		padding: 0,
		position: "absolute",
		width: 2,
	},
	bar: { borderTopColor: color.line, borderTopWidth: 1, flexGrow: 0 },
	keys: {
		gap: space.xs + 2,
		paddingHorizontal: space.sm,
		paddingVertical: space.sm,
	},
	key: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderCurve: "continuous",
		borderRadius: radius.sm,
		justifyContent: "center",
		minHeight: 40,
		minWidth: 44,
		paddingHorizontal: space.sm + 2,
	},
	keyOn: { backgroundColor: color.faint },
});
