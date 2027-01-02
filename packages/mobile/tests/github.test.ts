import { beforeEach, expect, it, vi } from "vitest";

/** The app's state as Android reports it: back in front a moment after the link arrives. */
const app = vi.hoisted(() => ({
	currentState: "background",
	listeners: new Set<(state: string) => void>(),
	addEventListener(_: string, listener: (state: string) => void) {
		app.listeners.add(listener);
		return { remove: () => app.listeners.delete(listener) };
	},
	front() {
		app.currentState = "active";
		for (const listener of [...app.listeners]) listener("active");
	},
}));
const opened = vi.hoisted(() => [] as string[]);
const broken = vi.hoisted(() => ({ install: false }));

vi.mock("react-native", () => ({ AppState: app }));
vi.mock("expo-web-browser", () => ({
	openAuthSessionAsync: async (url: string) => {
		if (url.includes("/installations/new")) {
			if (broken.install || app.currentState !== "active")
				throw new Error("WebBrowser is already open, only one can be open at a time");
			opened.push("install");
			return { type: "success", url: "ytimesy://github?installed=1" };
		}
		opened.push("link");
		setTimeout(app.front, 30);
		return { type: "success", url: "ytimesy://github?code=c&state=app.s" };
	},
}));
vi.mock("../src/lib/api", () => ({
	postJson: async (path: string) =>
		path.endsWith("/connect")
			? { url: "https://github.com/login/oauth/authorize?state=app.s" }
			: { installUrl: "https://github.com/apps/a/installations/new?state=app" },
}));
vi.mock("../src/lib/setup", () => ({
	askedState: () => "app.s",
	githubCode: () => "c",
}));

import { connectGithub } from "../src/lib/github";

beforeEach(() => {
	app.currentState = "background";
	app.listeners.clear();
	opened.length = 0;
	broken.install = false;
});

it("opens the installation page once the app is back in front, not before", async () => {
	expect(await connectGithub()).toBe(true);
	expect(opened).toEqual(["link", "install"]);
	expect(app.listeners.size).toBe(0);
});

it("stays linked when the installation page cannot open: the sheet offers it again", async () => {
	broken.install = true;
	expect(await connectGithub()).toBe(true);
	expect(opened).toEqual(["link"]);
});
