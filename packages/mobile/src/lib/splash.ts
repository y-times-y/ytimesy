import * as SplashScreen from "expo-splash-screen";

/** The longest the splash may cover a screen that never says it has drawn. */
const LIMIT = 1500;

/** Keeps the splash up until the first screen has drawn, so it appears whole. */
export function holdSplash() {
	void SplashScreen.preventAutoHideAsync().catch(() => {});
	setTimeout(showApp, LIMIT);
}

export function showApp() {
	void SplashScreen.hideAsync().catch(() => {});
}
