import { expect, it } from "vitest";
import {
	chatAddress,
	chatAddressInput,
	chatAddressOutput,
	chatIdInAddress,
	pageInAddress,
} from "./chat-address";

const id = "544c78fa-cc53-44fb-a963-30c58b0f0a93";
const href = (path: string) => new URL(path, "https://ytimesy.com");

it("reads the chat from /thread/<id> and from the older /?chat=<id>", () => {
	expect(chatIdInAddress({ pathname: `/thread/${id}`, search: "" })).toBe(id);
	expect(chatIdInAddress({ pathname: `/thread/${id}/`, search: "" })).toBe(id);
	expect(chatIdInAddress({ pathname: "/", search: `?chat=${id}` })).toBe(id);
	expect(chatIdInAddress({ pathname: "/", search: "" })).toBeNull();
	expect(chatIdInAddress({ pathname: "/thread/nope", search: "" })).toBeNull();
	expect(
		chatIdInAddress({ pathname: "/blog", search: `?chat=${id}` }),
	).toBeNull();
});

it("maps /thread/<id> to the page with that chat and back", () => {
	const input = chatAddressInput({
		url: href(`/thread/${id}?settings=plugins`),
	});
	expect(input?.pathname).toBe("/");
	expect(input?.searchParams.get("chat")).toBe(id);
	expect(input?.searchParams.get("settings")).toBe("plugins");
	const output = chatAddressOutput({
		url: href(`/?chat=${id}&settings=plugins`),
	});
	expect(output?.pathname).toBe(`/thread/${id}`);
	expect(output?.search).toBe("?settings=plugins");
});

it("leaves every other address alone", () => {
	for (const path of [
		"/",
		"/blog/harness",
		"/thread/not-an-id",
		"/?chat=nope",
	]) {
		expect(chatAddressInput({ url: href(path) })).toBeUndefined();
	}
	expect(chatAddressOutput({ url: href("/") })).toBeUndefined();
	expect(
		chatAddressOutput({ url: href(`/privacy?chat=${id}`) }),
	).toBeUndefined();
	expect(chatAddressOutput({ url: href("/?chat=nope") })).toBeUndefined();
});

it("builds the address of the open chat, keeping other parameters", () => {
	expect(chatAddress({ search: "", hash: "" }, id)).toBe(`/thread/${id}`);
	expect(chatAddress({ search: `?chat=${id}&project=p`, hash: "#x" }, id)).toBe(
		`/thread/${id}?project=p#x`,
	);
	expect(chatAddress({ search: `?chat=${id}`, hash: "" }, null)).toBe("/");
});

it("gives Issues, Pull requests and Memory their own address, and maps it to the page with that page open and back", () => {
	expect(pageInAddress({ pathname: "/issues", search: "" })).toBe("issues");
	expect(pageInAddress({ pathname: "/pull-requests/", search: "" })).toBe(
		"pull-requests",
	);
	expect(pageInAddress({ pathname: "/", search: "?page=memory" })).toBe(
		"memory",
	);
	expect(pageInAddress({ pathname: "/", search: "?page=nope" })).toBeNull();
	expect(pageInAddress({ pathname: `/thread/${id}`, search: "" })).toBeNull();
	// A page's address names no chat.
	expect(chatIdInAddress({ pathname: "/issues", search: "" })).toBeNull();

	const input = chatAddressInput({ url: href("/memory?settings=plugins") });
	expect(input?.pathname).toBe("/");
	expect(input?.searchParams.get("page")).toBe("memory");
	expect(input?.searchParams.get("settings")).toBe("plugins");
	const output = chatAddressOutput({ url: href("/?page=pull-requests&x=1") });
	expect(output?.pathname).toBe("/pull-requests");
	expect(output?.search).toBe("?x=1");
	expect(chatAddressInput({ url: href("/issues/12") })).toBeUndefined();
	expect(chatAddressOutput({ url: href("/?page=nope") })).toBeUndefined();
});

it("builds the address of an open page over the open chat's", () => {
	expect(chatAddress({ search: "", hash: "" }, id, "issues")).toBe("/issues");
	expect(chatAddress({ search: "?page=memory&x=1", hash: "" }, id)).toBe(
		`/thread/${id}?x=1`,
	);
	expect(
		chatAddress({ search: `?chat=${id}`, hash: "" }, id, "pull-requests"),
	).toBe("/pull-requests");
});
