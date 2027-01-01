import { APP_SIGN_IN_RETURN } from "#/domain/desktop-sign-in";
import { PHONE_APP_PARAM, PHONE_APP_VALUE } from "#/domain/phone-app-page";
import { RETURN_TO_PARAM } from "#/domain/return-to";

const KEY = "ytimesy:phone-app-page";

/**
 * Whether the phone app opened this page (its sign-in sheet, or Terms and
 * Privacy from its Settings), or a page reached from there in the same tab.
 * No analytics, replay or cookie question there: the app has none of them,
 * and a cookie banner inside an iPhone app calls for Apple's own question.
 */
export function openedFromPhoneApp(): boolean {
	if (typeof window === "undefined" || !window.location?.href) return false;
	const url = new URL(window.location.href);
	const now =
		url.searchParams.get(PHONE_APP_PARAM) === PHONE_APP_VALUE ||
		url.searchParams.get(RETURN_TO_PARAM) === APP_SIGN_IN_RETURN ||
		url.pathname === APP_SIGN_IN_RETURN;
	try {
		if (now) window.sessionStorage.setItem(KEY, "1");
		return now || window.sessionStorage.getItem(KEY) === "1";
	} catch {
		return now;
	}
}
