import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyDeviceHub } from "./device-hub-notify";

const secret = "h".repeat(40);
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

function capture() {
	const fetched: string[] = [];
	vi.stubGlobal("fetch", async (url: string) => {
		fetched.push(url);
		return Response.json({ delivered: true });
	});
	return fetched;
}

describe("the push to a computer's hub", () => {
	it("goes to the realtime service in production's shape", async () => {
		vi.stubEnv("YTIMESY_REALTIME_URL", "https://edge.example");
		vi.stubEnv("YTIMESY_REALTIME_SECRET", "r".repeat(40));
		const fetched = capture();
		expect(await notifyDeviceHub("d1", "turn")).toBe(true);
		expect(fetched).toEqual(["https://edge.example/device-hub/v1/notify"]);
	});

	it("goes to the development hub when one is configured, whatever the realtime service is", async () => {
		vi.stubEnv("YTIMESY_REALTIME_URL", "https://edge.example");
		vi.stubEnv("YTIMESY_REALTIME_SECRET", "r".repeat(40));
		vi.stubEnv("YTIMESY_DEV_DEVICE_HUB_URL", "http://127.0.0.1:8123");
		vi.stubEnv("YTIMESY_DEV_DEVICE_HUB_SECRET", secret);
		const fetched = capture();
		expect(await notifyDeviceHub("d1", "turn")).toBe(true);
		expect(fetched).toEqual(["http://127.0.0.1:8123/device-hub/v1/notify"]);
	});

	it("ignores the development hub in production", async () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("YTIMESY_REALTIME_URL", "https://edge.example");
		vi.stubEnv("YTIMESY_REALTIME_SECRET", "r".repeat(40));
		vi.stubEnv("YTIMESY_DEV_DEVICE_HUB_URL", "http://127.0.0.1:8123");
		vi.stubEnv("YTIMESY_DEV_DEVICE_HUB_SECRET", secret);
		const fetched = capture();
		await notifyDeviceHub("d1", "turn");
		expect(fetched).toEqual(["https://edge.example/device-hub/v1/notify"]);
	});
});
