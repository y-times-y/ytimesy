import {
	findNodeHandle,
	type GestureResponderEvent,
	Platform,
} from "react-native";

const PAD = Platform.OS === "ios" && Platform.isPad;
let last: number | undefined;

/** An iPad's menu opens out of the control that was pressed for it. */
export function rememberPressed(event: GestureResponderEvent) {
	if (PAD) last = findNodeHandle(event.currentTarget) ?? undefined;
}

export const pressedControl = () => last;
