/**
 * Negotiation memory backed by Cognee Cloud (knowledge-graph memory).
 *
 * Lives in the vault only: what worked against which buyer is seller strategy, as private as the
 * floors. Only desk-verified, structured facts are written (rounds, signed agreements, settlements,
 * quarterly rollups), never buyer free text, so a counterparty cannot plant memories.
 *
 * HTTP API: https://docs.cognee.ai/cognee-cloud/http-api
 *   X-Api-Key (+ X-Tenant-Id) on every request; tenant host https://tenant-<id>.<aws|gcp>.cognee.ai
 */

export interface MemoryConfig {
  url: string;
  /** Empty when the sandbox egress proxy injects X-Api-Key (COGNEE_KEY_BROKERED=1 on Archil). */
  apiKey: string;
  tenantId: string | null;
}

export type MemoryStatus =
  | { enabled: true; provider: "cognee-cloud"; host: string }
  | { enabled: false; reason: string };

export class MemoryError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "MemoryError";
    this.status = status;
  }
}

export interface Dataset {
  id: string;
  name: string;
}

export interface RememberResult {
  status: "running" | "completed" | "errored" | string;
  dataset_name: string;
  dataset_id: string;
  pipeline_run_id: string | null;
  items_processed: number;
  elapsed_seconds: number | null;
}

export type SearchType = "GRAPH_COMPLETION" | "RAG_COMPLETION" | "CHUNKS" | "SUMMARIES" | "TEMPORAL" | "GRAPH_COMPLETION_COT";

/** Reads and validates COGNEE_* settings. Catches the common mix-up of pasting the tenant id as the key. */
export function memoryConfig(env: Record<string, string | undefined>): { config: MemoryConfig | null; status: MemoryStatus } {
  const url = env.COGNEE_URL?.trim().replace(/\/+$/, "").replace(/\/api(\/v1)?$/, "");
  const brokered = env.COGNEE_KEY_BROKERED === "1";
  const apiKey = brokered ? "" : env.COGNEE_API_KEY?.trim();
  const tenantId = env.COGNEE_TENANT_ID?.trim() || /tenant-([0-9a-f-]{36})/i.exec(url ?? "")?.[1] || null;
  if (!url || apiKey === undefined || (!brokered && !apiKey)) return { config: null, status: { enabled: false, reason: "COGNEE_URL and COGNEE_API_KEY not set" } };
  if (!/^https:\/\//.test(url)) return { config: null, status: { enabled: false, reason: "COGNEE_URL must be https://tenant-<id>.<aws|gcp>.cognee.ai" } };
  if (tenantId && apiKey && apiKey.toLowerCase() === tenantId.toLowerCase()) {
    return { config: null, status: { enabled: false, reason: "COGNEE_API_KEY is the tenant id, not an API key (Cognee Cloud → API Keys → Keys)" } };
  }
  return { config: { url, apiKey, tenantId }, status: { enabled: true, provider: "cognee-cloud", host: new URL(url).host } };
}

const REMEMBER_BATCH = 90;

export class CogneeMemory {
  readonly config: MemoryConfig;
  readonly timeoutMs: number;

  constructor(config: MemoryConfig, timeoutMs = 60_000) {
    this.config = config;
    this.timeoutMs = timeoutMs;
  }

  private headers(json: boolean): Record<string, string> {
    return {
      ...(this.config.apiKey ? { "X-Api-Key": this.config.apiKey } : {}),
      ...(this.config.tenantId ? { "X-Tenant-Id": this.config.tenantId } : {}),
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  private async call<T>(method: string, path: string, body?: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    const isForm = body instanceof FormData;
    const res = await fetch(`${this.config.url}/api/v1${path}`, {
      method,
      headers: this.headers(body !== undefined && !isForm),
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { detail?: unknown; error?: unknown; remediation?: unknown };
        detail = [j.detail ?? j.error, j.remediation].filter(Boolean).map(String).join(" · ");
      } catch {}
      throw new MemoryError(res.status, `cognee ${method} ${path} → ${res.status}: ${detail}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  datasets(): Promise<Dataset[]> {
    return this.call<Dataset[]>("GET", "/datasets");
  }

  /**
   * Ingest text and build the graph (add + cognify). Cognee Cloud runs this in the background and
   * answers `status: "running"`; pass `wait` to block until the dataset reports completed.
   */
  /** Cognee takes at most 100 files per upload, so larger writes go in batches (each waited on when `wait` is set). */
  async remember(dataset: string, texts: string[], opts: { wait?: boolean; timeoutMs?: number } = {}): Promise<RememberResult> {
    let res: RememberResult | null = null;
    for (let i = 0; i < texts.length || !res; i += REMEMBER_BATCH) {
      const form = new FormData();
      form.set("datasetName", dataset);
      for (const t of texts.slice(i, i + REMEMBER_BATCH)) form.append("raw_data", t);
      res = await this.call<RememberResult>("POST", "/remember", form, 180_000);
      if (opts.wait && res.status === "running") {
        res.status = await this.waitForDataset(res.dataset_id, opts.timeoutMs);
      }
    }
    return res;
  }

  /** Processing status per dataset id, e.g. DATASET_PROCESSING_COMPLETED / _STARTED / _ERRORED. */
  status(datasetIds: string[]): Promise<Record<string, string>> {
    const qs = datasetIds.map((id) => `dataset=${encodeURIComponent(id)}`).join("&");
    return this.call("GET", `/datasets/status?${qs}`);
  }

  async waitForDataset(datasetId: string, timeoutMs = 300_000): Promise<RememberResult["status"]> {
    const deadline = Date.now() + timeoutMs;
    for (let delay = 1_000; Date.now() < deadline; delay = Math.min(delay * 1.5, 8_000)) {
      await new Promise((r) => setTimeout(r, delay));
      const s = (await this.status([datasetId]))[datasetId];
      if (s === "DATASET_PROCESSING_COMPLETED") return "completed";
      if (s === "DATASET_PROCESSING_ERRORED") throw new MemoryError(500, `cognee: processing failed for dataset ${datasetId}`);
    }
    throw new MemoryError(504, `cognee: dataset ${datasetId} still processing after ${Math.round(timeoutMs / 1000)}s`);
  }

  search(query: string, opts: { datasets?: string[]; searchType?: SearchType; topK?: number } = {}): Promise<unknown> {
    return this.call("POST", "/search", {
      query,
      search_type: opts.searchType ?? "GRAPH_COMPLETION",
      ...(opts.datasets ? { datasets: opts.datasets } : {}),
      ...(opts.topK ? { top_k: opts.topK } : {}),
    });
  }

  /** The dataset's knowledge graph: entities and the relations Cognee extracted between them. */
  graph(datasetId: string): Promise<{ nodes: Array<{ id: string; label: string; type: string; properties?: Record<string, unknown> }>; edges: Array<{ source: string; target: string; label: string }> }> {
    return this.call("GET", `/datasets/${encodeURIComponent(datasetId)}/graph`);
  }

  deleteDataset(id: string): Promise<unknown> {
    return this.call("DELETE", `/datasets/${encodeURIComponent(id)}`);
  }
}
