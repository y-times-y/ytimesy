import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MESSAGE = {
	to: "a@example.com",
	subject: "Your code",
	text: "123456",
	html: "<p>123456</p>",
};

async function freshEmail() {
	vi.resetModules();
	return import("./email");
}

describe("auth email from the Node origin (no send_email binding)", () => {
	beforeEach(() => {
		vi.stubEnv("AUTH_EMAIL_FROM", "noreply@ytimesy.com");
		vi.stubEnv("CLOUDFLARE_EMAIL_ACCOUNT_ID", "");
		vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "");
	});
	afterEach(() => vi.unstubAllEnvs());

	it("is not configured without a binding, REST settings or a forwarder", async () => {
		const email = await freshEmail();
		expect(email.authEmailDeliveryConfigured()).toBe(false);
	});

	it("is configured once the origin registers its forwarder, and sends through it", async () => {
		const email = await freshEmail();
		const forward = vi.fn(async () => undefined);
		email.registerAuthEmailForwarder(forward);
		expect(email.authEmailDeliveryConfigured()).toBe(true);
		expect(await email.sendOperationalEmail(MESSAGE)).toBe(true);
		expect(forward).toHaveBeenCalledWith(MESSAGE);
	});

	it("needs the sender address too: no AUTH_EMAIL_FROM means off", async () => {
		vi.stubEnv("AUTH_EMAIL_FROM", "");
		const email = await freshEmail();
		email.registerAuthEmailForwarder(async () => undefined);
		expect(email.authEmailDeliveryConfigured()).toBe(false);
	});

	it("turns a forwarding failure into a retryable send error", async () => {
		const email = await freshEmail();
		email.registerAuthEmailForwarder(async () => {
			throw new Error("The edge refused email (HTTP 503).");
		});
		await expect(email.sendOperationalEmail(MESSAGE)).rejects.toMatchObject({
			name: "AuthEmailSendError",
			retryable: true,
		});
	});

	it("prefers a Worker binding over the forwarder", async () => {
		const email = await freshEmail();
		const forward = vi.fn(async () => undefined);
		const send = vi.fn(async () => ({ messageId: "m" }));
		email.registerAuthEmailForwarder(forward);
		email.registerAuthEmailBinding({ send });
		await email.sendOperationalEmail(MESSAGE);
		expect(send).toHaveBeenCalledTimes(1);
		expect(forward).not.toHaveBeenCalled();
	});
});
