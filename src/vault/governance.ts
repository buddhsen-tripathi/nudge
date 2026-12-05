/**
 * Model governance for the seller agent (Coder AI Governance layer).
 *
 * Every strategic-reasoning call goes through `GovernedModel`, which:
 *  - routes traffic through Coder's AI Gateway when configured (centralized
 *    audit, model policy, spend tracking), or through Archil's egress proxy
 *    with brokered credentials so the sandbox never holds a key, or straight
 *    to OpenRouter for local development;
 *  - enforces a model allowlist, per-call timeout and per-deal token budget;
 *  - returns a call record for every attempt, which the desk persists to
 *    MongoDB next to the round it influenced.
 */
import OpenAI from "openai";

export type ModelRoute = "coder-ai-gateway" | "archil-brokered" | "openrouter" | "disabled";

export interface GovernancePolicy {
  allowed_models: string[];
  default_model: string;
  max_tokens_per_deal: number;
  max_calls_per_deal: number;
  call_timeout_ms: number;
  max_output_tokens: number;
}

export const DEFAULT_POLICY: GovernancePolicy = {
  allowed_models: [
    "anthropic/claude-opus-5.5",
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-haiku-5.5",
    "openai/gpt-5.5",
    "google/gemini-3.5-flash",
  ],
  default_model: "anthropic/claude-sonnet-5.5",
  max_tokens_per_deal: 40_000,
  max_calls_per_deal: 16,
  call_timeout_ms: 20_000,
  max_output_tokens: 2_000,
};

/** Analyst-agent conversations: total tokens per conversation and per-call timeout (longer: it streams prose). */
const AGENT_TOKEN_BUDGET = 400_000;
const AGENT_CALL_TIMEOUT_MS = 90_000;

export interface ModelCallRecord {
  deal_id: string;
  round_number: number;
  route: ModelRoute;
  model: string;
  prompt_sha256: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  outcome: "ok" | "timeout" | "error" | "budget_exceeded" | "policy_blocked" | "invalid_output";
  detail?: string;
  at: string;
}

export interface GovernanceEnv {
  OPENROUTER_API_KEY?: string;
  OPENROUTER_BASE_URL?: string;
  CODER_AI_GATEWAY_URL?: string;
  CODER_SESSION_TOKEN?: string;
  NUDGE_LLM_BROKERED?: string;
  NUDGE_MODEL?: string;
  NUDGE_STRATEGIST?: string;
}

export function resolveRoute(env: GovernanceEnv): { route: ModelRoute; baseURL?: string; apiKey?: string } {
  const mode = (env.NUDGE_STRATEGIST ?? "auto").toLowerCase();
  if (mode === "deterministic") return { route: "disabled" };
  if (env.CODER_AI_GATEWAY_URL && env.CODER_SESSION_TOKEN) {
    // Coder AI Gateway (OpenAI-compatible endpoint, upstream configured to OpenRouter).
    return { route: "coder-ai-gateway", baseURL: env.CODER_AI_GATEWAY_URL, apiKey: env.CODER_SESSION_TOKEN };
  }
  if (env.NUDGE_LLM_BROKERED === "1") {
    // In the Archil sandbox: egress firewall forwards openrouter.ai to the Coder gateway and injects the token.
    return { route: "archil-brokered", baseURL: env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1", apiKey: "brokered-by-archil-egress" };
  }
  if (env.OPENROUTER_API_KEY) {
    return { route: "openrouter", baseURL: env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY };
  }
  return { route: "disabled" };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface StructuredRequest {
  deal_id: string;
  round_number: number;
  system: string;
  user: string;
  schema_name: string;
  schema: Record<string, unknown>;
}

export class GovernedModel {
  readonly route: ModelRoute;
  readonly model: string;
  readonly policy: GovernancePolicy;
  private client: OpenAI | null;
  private usage = new Map<string, { tokens: number; calls: number }>();

  constructor(env: GovernanceEnv, policy: GovernancePolicy = DEFAULT_POLICY) {
    this.policy = policy;
    const resolved = resolveRoute(env);
    this.model = env.NUDGE_MODEL ?? policy.default_model;
    if (resolved.route !== "disabled" && !policy.allowed_models.includes(this.model)) {
      // Model policy: an unapproved model disables LLM reasoning rather than silently running it.
      this.route = "disabled";
      this.client = null;
      return;
    }
    this.route = resolved.route;
    this.client =
      resolved.route === "disabled"
        ? null
        : new OpenAI({
            apiKey: resolved.apiKey,
            baseURL: resolved.baseURL,
            timeout: policy.call_timeout_ms,
            maxRetries: 0,
            defaultHeaders: { "HTTP-Referer": "https://nudge.deals", "X-Title": "Nudge Seller Agent" },
          });
  }

  get enabled() {
    return this.client !== null;
  }

  usageFor(dealId: string) {
    return this.usage.get(dealId) ?? { tokens: 0, calls: 0 };
  }

  /**
   * Streamed chat for the operator's analyst agent: same route, allowlist and timeout as negotiation calls, plus a
   * token budget per conversation. Yields raw chunks; returns nothing when model reasoning is disabled.
   */
  async *chatStream(req: {
    session: string;
    messages: OpenAI.Chat.ChatCompletionMessageParam[];
    tools?: OpenAI.Chat.ChatCompletionTool[];
    max_output_tokens?: number;
  }): AsyncGenerator<OpenAI.Chat.ChatCompletionChunk> {
    if (!this.client) throw new Error("model reasoning is disabled on this vault (no model route)");
    const key = `agent:${req.session}`;
    const used = this.usageFor(key);
    if (used.tokens >= AGENT_TOKEN_BUDGET) throw new Error(`conversation budget used (${used.tokens} tokens); clear the chat to start over`);
    const stream = await this.client.chat.completions.create(
      {
        model: this.model,
        messages: req.messages,
        ...(req.tools?.length ? { tools: req.tools } : {}),
        max_completion_tokens: req.max_output_tokens ?? 1_800,
        temperature: 0.3,
        stream: true,
        stream_options: { include_usage: true },
      },
      { timeout: AGENT_CALL_TIMEOUT_MS },
    );
    let tokens = 0;
    for await (const chunk of stream) {
      if (chunk.usage) tokens = (chunk.usage.prompt_tokens ?? 0) + (chunk.usage.completion_tokens ?? 0);
      yield chunk;
    }
    const now = this.usageFor(key);
    this.usage.set(key, { tokens: now.tokens + tokens, calls: now.calls + 1 });
  }

  /** Run one structured-output call under policy. Never throws: failures come back as a record with no value. */
  async structured(req: StructuredRequest): Promise<{ value: unknown | null; record: ModelCallRecord }> {
    const started = Date.now();
    const base = {
      deal_id: req.deal_id,
      round_number: req.round_number,
      route: this.route,
      model: this.model,
      prompt_sha256: await sha256(req.system + "\n" + req.user),
      at: new Date().toISOString(),
    };
    const finish = (outcome: ModelCallRecord["outcome"], extra: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
      ...base,
      input_tokens: 0,
      output_tokens: 0,
      latency_ms: Date.now() - started,
      outcome,
      ...extra,
    });

    if (!this.client) return { value: null, record: finish("policy_blocked", { detail: "model reasoning disabled" }) };
    const used = this.usageFor(req.deal_id);
    if (used.tokens >= this.policy.max_tokens_per_deal || used.calls >= this.policy.max_calls_per_deal) {
      return { value: null, record: finish("budget_exceeded", { detail: `deal budget used: ${used.tokens} tokens, ${used.calls} calls` }) };
    }

    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        max_completion_tokens: this.policy.max_output_tokens,
        reasoning_effort: "low",
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: req.schema_name, strict: true, schema: req.schema },
        },
      });
      const input = response.usage?.prompt_tokens ?? 0;
      const output = response.usage?.completion_tokens ?? 0;
      this.usage.set(req.deal_id, { tokens: used.tokens + input + output, calls: used.calls + 1 });
      const text = response.choices[0]?.message?.content ?? "";
      let value: unknown = null;
      try {
        value = JSON.parse(text);
      } catch {
        return { value: null, record: finish("invalid_output", { input_tokens: input, output_tokens: output, detail: "non-JSON output" }) };
      }
      return { value, record: finish("ok", { input_tokens: input, output_tokens: output }) };
    } catch (error) {
      this.usage.set(req.deal_id, { tokens: used.tokens, calls: used.calls + 1 });
      if (error instanceof OpenAI.APIConnectionTimeoutError) return { value: null, record: finish("timeout") };
      if (error instanceof OpenAI.APIError) {
        return { value: null, record: finish("error", { detail: `${error.status ?? "network"}: ${error.message.slice(0, 160)}` }) };
      }
      return { value: null, record: finish("error", { detail: error instanceof Error ? error.message.slice(0, 160) : "unknown" }) };
    }
  }
}
