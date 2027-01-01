/** Marks a web page the phone app opened (src/features/analytics/phone-app-page.ts). */
export const PHONE_APP_PARAM = "from";
export const PHONE_APP_VALUE = "phone-app";

export const phoneAppPage = (base: string, path: string) =>
	`${base}${path}?${PHONE_APP_PARAM}=${PHONE_APP_VALUE}`;
