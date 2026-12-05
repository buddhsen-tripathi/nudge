/** HTTP client for the seller's vault (Archil sandbox). */
import type { RoundRequest, RoundResponse, VaultInfo } from "../shared/vault-api.ts";
import type { DeskEnv } from "./db.ts";

export class VaultUnavailable extends Error {
  override name = "VaultUnavailable";
}

function headers(env: DeskEnv): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", "x-vault-desk-token": env.VAULT_DESK_TOKEN };
  if (env.ARCHIL_PORT_TOKEN) h["X-Archil-Token"] = env.ARCHIL_PORT_TOKEN;
  return h;
}

export async function vaultInfo(env: DeskEnv, timeoutMs = 2_500): Promise<VaultInfo> {
  try {
    const res = await fetch(`${env.VAULT_URL}/info`, { headers: headers(env), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new VaultUnavailable(`vault /info returned ${res.status}`);
    return (await res.json()) as VaultInfo;
  } catch (error) {
    if (error instanceof VaultUnavailable) throw error;
    throw new VaultUnavailable(`vault unreachable at ${env.VAULT_URL}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function vaultRound(env: DeskEnv, req: RoundRequest, timeoutMs = 45_000): Promise<RoundResponse> {
  let res: Response;
  try {
    res = await fetch(`${env.VAULT_URL}/rounds`, { method: "POST", headers: headers(env), body: JSON.stringify(req), signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new VaultUnavailable(`vault unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!res.ok) throw new VaultUnavailable(`vault /rounds returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as RoundResponse;
}
