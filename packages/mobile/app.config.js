const BASE_URL = (process.env.EXPO_PUBLIC_YTIMESY_URL ?? "https://ytimesy.com").replace(/\/$/, "");

/**
 * app.json, and where small updates come from: our own address, so the service
 * behind it can change without a new app. An update only reaches apps with the
 * same native part; CI works that out once and hands it over as YTIMESY_RUNTIME.
 */
module.exports = ({ config }) => ({
	...config,
	runtimeVersion: process.env.YTIMESY_RUNTIME || { policy: "fingerprint" },
	updates: {
		// Publishing wants Expo's own address here; the installed app keeps ours.
		url: process.env.YTIMESY_UPDATE_URL || `${BASE_URL}/api/phone/app-update`,
		checkAutomatically: "ON_LOAD",
		// Never hold the first screen back for an update.
		fallbackToCacheTimeout: 0,
	},
});
