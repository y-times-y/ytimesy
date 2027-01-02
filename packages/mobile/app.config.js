const BASE_URL = (process.env.EXPO_PUBLIC_YTIMESY_URL ?? "https://ytimesy.com").replace(/\/$/, "");

/**
 * The box on an iPhone's Lock Screen. Only for iPhone builds (Expo's
 * machines say so; anywhere else set YTIMESY_PLATFORM=ios): named for Android
 * too, it would change the native part's fingerprint and cut the installed
 * Android apps off from small updates.
 */
const IPHONE_PLUGINS =
	(process.env.YTIMESY_PLATFORM ?? process.env.EAS_BUILD_PLATFORM) === "ios"
		? [["expo-widgets", { enablePushNotifications: true, frequentUpdates: true }]]
		: [];

/**
 * app.json, and where small updates come from: our own address, so the service
 * behind it can change without a new app. An update only reaches apps with the
 * same native part; CI works that out once and hands it over as YTIMESY_RUNTIME.
 */
module.exports = ({ config }) => ({
	...config,
	plugins: [...config.plugins, ...IPHONE_PLUGINS],
	runtimeVersion: process.env.YTIMESY_RUNTIME || { policy: "fingerprint" },
	updates: {
		// Publishing wants Expo's own address here; the installed app keeps ours.
		url: process.env.YTIMESY_UPDATE_URL || `${BASE_URL}/api/phone/app-update`,
		checkAutomatically: "ON_LOAD",
		// Never hold the first screen back for an update.
		fallbackToCacheTimeout: 0,
	},
});
