import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { Effect } from "effect";
import { z } from "zod";
import { modelProvider } from "#/domain/model-connection";
import { modelConnectionProblem } from "#/domain/model-connection-problem";
import { browseModels } from "#/server/adapters/browse-models";
import { noteConnectStep } from "#/server/adapters/connect-steps";
import {
	listModelConnections,
	removeModelConnection,
} from "#/server/adapters/model-connections";
import { requireUser } from "#/server/auth/auth";
import { requireSameOrigin } from "#/server/http";
import {
	connectApiModels,
	verifyApiModel,
} from "#/server/services/model-connections";

export const getBrowseModels = createServerFn({ method: "GET" }).handler(
	async () => {
		await requireUser(getRequest().headers);
		return browseModels();
	},
);

export const getModelConnections = createServerFn({ method: "GET" }).handler(
	async () => {
		const user = await requireUser(getRequest().headers);
		return listModelConnections(user.id);
	},
);

export const saveModelConnectionFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({
				id: z.uuid().optional(),
				provider: modelProvider,
				label: z.string().min(1).max(80),
				apiKey: z.string().min(8).max(4096),
				baseUrl: z.string().max(2048).optional(),
			})
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		const request = getRequest();
		requireSameOrigin(request);
		const user = await requireUser(request.headers);
		const source =
			data.provider === "compatible" ? "custom_endpoint" : "api_key";
		try {
			await Effect.runPromise(connectApiModels(user.id, data));
			noteConnectStep(user.id, source, "connected");
		} catch (error) {
			noteConnectStep(user.id, source, "failed");
			throw new Error(
				modelConnectionProblem(error) ??
					"Could not connect. Check the address and the API key.",
			);
		}
		return listModelConnections(user.id);
	});

export const verifyModelConnectionFn = createServerFn({ method: "POST" })
	.validator((data: unknown) =>
		z
			.object({ connectionId: z.uuid(), modelId: z.string().min(1).max(512) })
			.strict()
			.parse(data),
	)
	.handler(async ({ data }) => {
		const request = getRequest();
		requireSameOrigin(request);
		const user = await requireUser(request.headers);
		try {
			await Effect.runPromise(
				verifyApiModel(user.id, data.connectionId, data.modelId),
			);
		} catch (error) {
			throw new Error(
				modelConnectionProblem(error) ??
					"The test failed. Check model access and credit, then try again in 30 seconds.",
			);
		}
		return listModelConnections(user.id);
	});

export const deleteModelConnectionFn = createServerFn({ method: "POST" })
	.validator((data: unknown) => z.object({ id: z.uuid() }).strict().parse(data))
	.handler(async ({ data }) => {
		const request = getRequest();
		requireSameOrigin(request);
		const user = await requireUser(request.headers);
		await removeModelConnection(user.id, data.id);
		return listModelConnections(user.id);
	});
