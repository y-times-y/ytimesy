import * as Application from "expo-application";
import * as Updates from "expo-updates";
import { Platform } from "react-native";

/**
 * The installed Android build, which a new app must be above; 0 anywhere else.
 * Asked of the phone: a small update runs on more than one build.
 */
export const APP_BUILD =
	!__DEV__ && Platform.OS === "android"
		? Number(Application.nativeBuildVersion) || 0
		: 0;

/** The small update this is, or nothing when it came with the app. */
export const APP_UPDATE =
	(!Updates.isEmbeddedLaunch && Updates.updateId?.slice(0, 8)) || null;

/** Which code runs, for a crash report and the end of Settings. */
export const APP_RUNS = [APP_BUILD || null, APP_UPDATE]
	.filter(Boolean)
	.join(" ");
