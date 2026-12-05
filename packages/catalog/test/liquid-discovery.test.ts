import { describe, expect, test } from "bun:test";
import { liquidModelManagerOptions } from "../src/provider-models/special";
import { jsonFetch } from "./helpers/ucatalog2";

const card = (name: string) => ({ name, description: "", release_date: "2026-11-23", input_modalities: ["text"] });

describe("Liquid model discovery", () => {
	test("lists a model newer than the seed and keeps authored seed pricing", async () => {
		const { fetch, calls } = jsonFetch({ models: [card("d1.2-ultra"), card("d1.9-ultra")] });
		const options = liquidModelManagerOptions({ apiKey: "liquid-secret", fetch });
		const models = (await options.fetchDynamicModels?.()) ?? [];

		expect(calls.map(call => call.url)).toEqual(["https://api.liquid.ai/decisions/v1/models"]);
		const ultra = models.find(model => model.id === "d1.2-ultra");
		expect(ultra?.cost.input).toBe(0.042);
		const added = models.find(model => model.id === "d1.9-ultra");
		expect(added).toMatchObject({
			api: "liquid-systemone",
			provider: "liquid",
			baseUrl: "https://api.liquid.ai",
			kind: "judge",
		});
		expect(models.filter(model => model.id === "d1.2-ultra")).toHaveLength(1);
	});

	test("keeps the seed when the listing fails, and skips discovery without a key", async () => {
		const failing = liquidModelManagerOptions({
			apiKey: "k",
			fetch: async () => new Response("nope", { status: 500 }),
		});
		expect(await failing.fetchDynamicModels?.()).toBeNull();
		expect(liquidModelManagerOptions().fetchDynamicModels).toBeUndefined();
	});
});
