/** The name a computer gets when it pairs by itself; the person can rename it on the web later. */
export function defaultComputerName(platform: string | undefined) {
	if (platform === "darwin") return "My Mac";
	if (platform === "win32") return "My Windows PC";
	return "My computer";
}
