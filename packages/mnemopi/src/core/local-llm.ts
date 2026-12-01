import {
	type Api,
	type ApiKey,
	type AssistantMessage,
	completeSimple,
	type FetchImpl,
	type Model,
	retryTransientCompletion,
	withAuth,
} from "@oh-my-pi/pi-ai";
import { ProviderHttpError } from "@oh-my-pi/pi-ai/error";
import { fetchWithRetry } from "@oh-my-pi/pi-utils";
import { compile } from "@oh-my-pi/pi-utils/template";
import { envFlag, envInt, envString } from "../util/env";
import { callHostLlm, getHostLlmBackend } from "./llm-backends";
import {
	getMnemopiRuntimeOptions,
	isPiAiModel,
	type MnemopiLlmCompleteOptions,
	type MnemopiLlmCompletion,
} from "./runtime-options";
import sleepSummaryPrompt from "./sleep-summary.md" with { type: "text" };

const sleepSummaryTemplate = compile(sleepSummaryPrompt);

export interface RemoteLlmOptions {
	fetch?: FetchImpl;
}

function activeLlmOptions() {
	return getMnemopiRuntimeOptions()?.llm;
}

function activeCustomCompletion(): MnemopiLlmCompletion | undefined {
	return activeLlmOptions()?.complete;
}

function activePiAiModel(): Model<Api> | undefined {
	const model = activeLlmOptions()?.model;
	return isPiAiModel(model) ? model : undefined;
}

function stripTrailingSlash(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) {
		end -= 1;
	}
	return end === value.length ? value : value.slice(0, end);
}

function llmEnabled(): boolean {
	const active = activeLlmOptions();
	if (active?.enabled !== undefined) {
		return active.enabled;
	}
	if (activeCustomCompletion() !== undefined || activePiAiModel() !== undefined) {
		return true;
	}
	return envFlag("MNEMOPI_LLM_ENABLED", true);
}

function llmMaxTokens(): number {
	const active = activeLlmOptions();
	if (active?.maxTokens !== undefined) {
		return active.maxTokens;
	}
	return envInt("MNEMOPI_LLM_MAX_TOKENS", 2048);
}

function hostLlmEnabled(): boolean {
	if (activeCustomCompletion() !== undefined || activePiAiModel() !== undefined) {
		return false;
	}
	const active = activeLlmOptions();
	if (active?.baseUrl !== undefined || (typeof active?.model === "string" && active.model !== "")) {
		return false;
	}
	return envFlag("MNEMOPI_HOST_LLM_ENABLED", false);
}

function llmBaseUrl(): string {
	const active = activeLlmOptions();
	if (active?.baseUrl !== undefined) {
		return stripTrailingSlash(active.baseUrl);
	}
	return stripTrailingSlash(envString("MNEMOPI_LLM_BASE_URL"));
}

function llmModelName(): string {
	const model = activeLlmOptions()?.model;
	if (typeof model === "string") {
		return model;
	}
	return envString("MNEMOPI_LLM_MODEL") || "local";
}

function llmApiKey(): ApiKey {
	const active = activeLlmOptions();
	if (active?.apiKey !== undefined) {
		return active.apiKey;
	}
	return envString("MNEMOPI_LLM_API_KEY");
}

export async function callConfiguredCompletion(
	prompt: string,
	temperature: number,
	opts: MnemopiLlmCompleteOptions = {},
): Promise<string | null> {
	const completion = activeCustomCompletion();
	if (completion !== undefined) {
		const raw = await completion(prompt, {
			maxTokens: opts.maxTokens ?? llmMaxTokens(),
			temperature,
			timeout: opts.timeout,
			provider: opts.provider,
			model: opts.model,
			task: opts.task,
		});
		return typeof raw === "string" ? raw : null;
	}
	const model = activePiAiModel();
	if (model === undefined) {
		return null;
	}
	try {
		const message = await retryTransientCompletion(
			() =>
				completeSimple(
					model,
					{
						messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
					},
					{
						apiKey: llmApiKey() || undefined,
						maxTokens: opts.maxTokens ?? llmMaxTokens(),
						temperature,
					},
				),
			{ provider: model.provider },
		);
		return assistantText(message).trim() || null;
	} catch {
		return null;
	}
}

function assistantText(message: AssistantMessage): string {
	return message.content
		.filter((block): block is Extract<AssistantMessage["content"][number], { type: "text" }> => block.type === "text")
		.map(block => block.text)
		.join("\n");
}

function hostBackendWillHandleCall(): boolean {
	return llmEnabled() && hostLlmEnabled() && getHostLlmBackend() !== null;
}

export function configuredLlmWillHandleCall(): boolean {
	return llmEnabled() && (activeCustomCompletion() !== undefined || activePiAiModel() !== undefined);
}

/** The host LLM's trimmed answer (provider/model from the environment), or null when empty; shared by host-first callers. */
export async function callHostLlmText(prompt: string, maxTokens: number, temperature: number): Promise<string | null> {
	const raw = await callHostLlm(prompt, {
		maxTokens,
		temperature,
		timeout: 15,
		provider: envString("MNEMOPI_HOST_LLM_PROVIDER").trim() || null,
		model: envString("MNEMOPI_HOST_LLM_MODEL").trim() || null,
	});
	const text = typeof raw === "string" ? raw.trim() : "";
	return text === "" ? null : text;
}

export function cleanOutput(text: string): string {
	return text
		.replaceAll("<|assistant|>", "")
		.replaceAll("<|user|>", "")
		.replaceAll("</s>", "")
		.trim()
		.replace(/^(?:\s*<think>[\s\S]*?<\/think>)+\s*/i, "")
		.replace(/^(Summarize the following memories.*?[.!?:]\s*)/is, "")
		.replace(/^(Preserve facts.*?[.!?:]\s*)/is, "")
		.replace(/^Source:.*?\n/im, "")
		.replace(/^\s*[-*]\s.*\n/gm, "")
		.trim();
}

export function llmAvailable(): boolean {
	if (configuredLlmWillHandleCall()) {
		return true;
	}
	if (hostBackendWillHandleCall()) {
		return true;
	}
	return llmEnabled() && llmBaseUrl() !== "";
}

export async function callRemoteLlm(
	prompt: string,
	temperature = 0.3,
	options: RemoteLlmOptions = {},
): Promise<string | null> {
	if (activeLlmOptions()?.allowRemote?.() === false) return null;
	const baseUrl = llmBaseUrl();
	if (baseUrl === "") {
		return null;
	}

	const body = JSON.stringify({
		model: llmModelName(),
		messages: [{ role: "user", content: prompt }],
		max_tokens: llmMaxTokens(),
		temperature,
		stop: ["</s>", "<|user|>"],
	});
	const fetchImpl = options.fetch ?? fetch;
	try {
		// withAuth re-resolves the key on 401 (force-refresh, then sibling
		// rotation) when the configured key is a resolver. An empty static key
		// attempts without an Authorization header (local/proxy setups).
		const response = await withAuth(llmApiKey(), async key => {
			const headers: Record<string, string> = { "Content-Type": "application/json" };
			if (key !== "") {
				headers.Authorization = `Bearer ${key}`;
			}
			const res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
				method: "POST",
				headers,
				body,
				signal: AbortSignal.timeout(60000),
				fetch: (input, init) => {
					if (activeLlmOptions()?.allowRemote?.() === false) throw new Error("Remote LLM is not allowed");
					return fetchImpl(input, init);
				},
			});
			if (res.status === 401) {
				throw new ProviderHttpError("mnemopi remote LLM request unauthorized (401)", 401, { headers: res.headers });
			}
			return res;
		});
		if (!response.ok) {
			return null;
		}
		const data = (await response.json()) as {
			choices?: Array<{ message?: { content?: unknown } }>;
		};
		const content = data.choices?.[0]?.message?.content;
		return typeof content === "string" ? content : null;
	} catch {
		return null;
	}
}

export async function callLocalLlm(_prompt: string): Promise<string | null> {
	return null;
}

type SleepLlmRoute = "configured" | "host" | "remote";

function sleepLlmRoute(): SleepLlmRoute | null {
	if (configuredLlmWillHandleCall()) return "configured";
	if (hostBackendWillHandleCall()) return "host";
	return llmEnabled() && llmBaseUrl() !== "" && !envFlag("MNEMOPI_FORCE_LOCAL", false) ? "remote" : null;
}

function buildSleepPrompt(memories: readonly string[], source: string, remote: boolean): string {
	const items = memories.filter(Boolean);
	const fields = {
		source,
		memories: items.map(memory => `- ${memory}`).join("\n"),
		memory_count: String(items.length),
	};
	const override = activeLlmOptions()?.consolidationPrompt || envString("MNEMOPI_SLEEP_PROMPT").trim();
	if (override) {
		return override.replace(
			/\{(source|memories|memory_count)\}/g,
			(_match: string, field: keyof typeof fields) => fields[field],
		);
	}
	return sleepSummaryTemplate.render({ ...fields, remote }).text;
}

function estimateTokens(text: string): number {
	return Math.max(1, Math.ceil(text.length / 4));
}

function sleepPromptBudget(route: SleepLlmRoute): number {
	const context = route === "host" ? envInt("MNEMOPI_HOST_LLM_N_CTX", 32000) : envInt("MNEMOPI_LLM_N_CTX", 2048);
	const outputReserve = Math.min(llmMaxTokens(), Math.max(128, Math.floor(context / 4)));
	return Math.max(64, context - 80 - outputReserve - Math.floor(context * 0.2));
}

function chunkMemoriesByBudget(memories: readonly string[], available: number, requireAll: boolean): string[][] {
	const chunks: string[][] = [];
	let chunk: string[] = [];
	let tokens = 0;
	for (const memory of memories) {
		const cost = estimateTokens(memory) + 1; // Bullet and newline.
		if (cost > available) {
			// A partial prompt must not represent rows that sleep will claim as a group.
			if (requireAll) return [];
			continue;
		}
		if (tokens + cost > available) {
			chunks.push(chunk);
			chunk = [];
			tokens = 0;
		}
		chunk.push(memory);
		tokens += cost;
	}
	if (chunk.length > 0) chunks.push(chunk);
	return chunks;
}

export async function summarizeMemories(
	memories: readonly string[],
	source = "",
	options: RemoteLlmOptions & { requireAll?: boolean } = {},
): Promise<string | null> {
	const route = sleepLlmRoute();
	if (route === null || memories.length === 0) return null;

	const remote = route === "remote";
	const budget = sleepPromptBudget(route);
	const chunks = chunkMemoriesByBudget(
		memories,
		budget - estimateTokens(buildSleepPrompt([], source, remote)),
		options.requireAll ?? false,
	);
	const summarizeChunk = async (chunk: readonly string[], chunkSource: string): Promise<string | null> => {
		const prompt = buildSleepPrompt(chunk, chunkSource, remote);
		if (estimateTokens(prompt) > budget) return null;
		if (route === "host") return callHostLlmText(prompt, llmMaxTokens(), 0.3);
		const raw = remote ? await callRemoteLlm(prompt, 0.3, options) : await callConfiguredCompletion(prompt, 0.3);
		return raw === null ? null : cleanOutput(raw) || null;
	};

	const chunkSummaries: string[] = [];
	for (const chunk of chunks) {
		const summary = await summarizeChunk(chunk, source);
		if (summary !== null) {
			chunkSummaries.push(summary);
		} else if (options.requireAll) {
			return null;
		}
	}

	if (chunkSummaries.length === 0) {
		return null;
	}
	if (chunkSummaries.length > 1) {
		const final = await summarizeChunk(chunkSummaries, `${source} [chunked ${chunks.length} parts]`);
		if (options.requireAll) return final;
		return final ?? chunkSummaries[0] ?? null;
	}
	return chunkSummaries[0] ?? null;
}
