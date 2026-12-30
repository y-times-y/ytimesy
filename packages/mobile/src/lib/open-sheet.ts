import { type Href, router } from "expo-router";
import { Platform } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

/**
 * Opens a sheet from a screen where someone may be typing. Android lifts a
 * sheet that opens over the keyboard and leaves it there, its title under the
 * clock, so the keyboard goes first.
 */
export async function openSheet(href: Href) {
	if (Platform.OS === "android" && KeyboardController.isVisible())
		await KeyboardController.dismiss();
	router.push(href);
}
