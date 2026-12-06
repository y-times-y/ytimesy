/**
 * The desktop app asks one question the first time content would reach
 * ytimesy's cloud agents: "Let ytimesy learn from my cloud chats". Nothing
 * about it is asked at onboarding, and a chat on the person's own computer
 * never triggers it. The answer lives with the account's training choice
 * (training_consent; an answer given on the web counts).
 */

/** Machine-readable reason a cloud turn is refused until the question is answered. */
export const CLOUD_CONSENT_REQUIRED = "cloud_consent_required";

export const CLOUD_CONSENT_REFUSAL =
	"Choose whether ytimesy may learn from your cloud chats before using the cloud: use Continue in the cloud dialog, or set it in Settings > Privacy. Nothing was sent.";

/**
 * Whether the server refuses a send: only from the desktop app, only to the
 * cloud, only while the account has not answered. The web asks on its first
 * screen and is not gated here.
 */
export function cloudConsentRefused(input: {
	readonly desktop: boolean;
	readonly toCloud: boolean;
	readonly answered: boolean;
}) {
	return input.desktop && input.toCloud && !input.answered;
}

/**
 * Whether a composer send runs in the cloud: a local model route and a chat
 * or new chat placed on a computer never do.
 */
export function sendRunsInCloud(input: {
	readonly localModel: boolean;
	readonly newLocalPlace: boolean;
	/** The existing chat's place; null for a new chat. */
	readonly chatPlace: "cloud" | "device" | null;
}) {
	if (input.localModel || input.newLocalPlace) return false;
	return input.chatPlace !== "device";
}

/** The page's own memory that this account answered, so the dialog never repeats. */
export function cloudConsentFlagKey(userId: string) {
	return `ytimesy.cloud-consent.${userId}`;
}

export function readCloudConsentFlag(userId: string): boolean {
	try {
		return (
			globalThis.localStorage?.getItem(cloudConsentFlagKey(userId)) === "1"
		);
	} catch {
		return false;
	}
}

export function writeCloudConsentFlag(userId: string) {
	try {
		globalThis.localStorage?.setItem(cloudConsentFlagKey(userId), "1");
	} catch {
		// Storage refused: the server's record still stops the dialog.
	}
}
