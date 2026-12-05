import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { desk, errorMessage, vault, type LiquidityMode, type MandatePatch, type MarketView, type SimulationInput } from "./api";
import { LOCAL_VAULT_URL, useSetting } from "./settings";

export const keys = {
  overview: (ownerKey: string) => ["desk", "overview", ownerKey] as const,
  deal: (ownerKey: string, id: string) => ["desk", "deal", ownerKey, id] as const,
  vaultInfo: (url: string) => ["vault", "info", url] as const,
  mandate: (url: string, token: string) => ["vault", "mandate", url, token] as const,
  market: (url: string, token: string) => ["vault", "market", url, token] as const,
  memory: (url: string, token: string) => ["vault", "memory", url, token] as const,
};

export function useOverview() {
  const ownerKey = useSetting("ownerKey");
  return useQuery({
    queryKey: keys.overview(ownerKey),
    queryFn: desk.overview,
    refetchInterval: 3_000,
    placeholderData: keepPreviousData,
  });
}

export function useDeal(id: string) {
  const ownerKey = useSetting("ownerKey");
  return useQuery({
    queryKey: keys.deal(ownerKey, id),
    queryFn: () => desk.deal(id),
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return 4_000;
      const live = d.deal.status === "NEGOTIATING" || (d.escrow && d.escrow.next !== null);
      return live ? 2_500 : 12_000;
    },
  });
}

/** Advance any deal's escrow one step; pass the deal id to mutate(). */
export function useAdvanceEscrow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dealId: string) => desk.advanceEscrow(dealId),
    onSuccess: (escrow) => {
      toast.success(`Escrow advanced to ${escrow.state.replaceAll("_", " ").toLowerCase()}`);
      return qc.invalidateQueries({ queryKey: ["desk"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** Where the browser talks to the seller vault: override → desk-reported URL → local default. */
export function useVaultUrl(): { url: string; source: "override" | "desk" | "default" } {
  const override = useSetting("vaultUrl");
  const overview = useOverview();
  if (override) return { url: override, source: "override" };
  if (overview.data?.vault.url) return { url: overview.data.vault.url, source: "desk" };
  return { url: LOCAL_VAULT_URL, source: "default" };
}

export function useVaultInfo(url: string) {
  return useQuery({ queryKey: keys.vaultInfo(url), queryFn: () => vault.info(url), refetchInterval: 10_000, retry: false });
}

export function useMandate(url: string) {
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: keys.mandate(url, token), queryFn: () => vault.mandate(url), retry: false });
}

function useMandateMutation<TArg>(url: string, fn: (url: string, arg: TArg) => ReturnType<typeof vault.mandate>, success: string) {
  const qc = useQueryClient();
  const token = useSetting("vaultToken");
  return useMutation({
    mutationFn: (arg: TArg) => fn(url, arg),
    onSuccess: (m) => {
      qc.setQueryData(keys.mandate(url, token), m);
      toast.success(success, { description: `Mandate v${m.version} written to the vault disk` });
      return Promise.all([
        qc.invalidateQueries({ queryKey: ["vault", "info"] }),
        qc.invalidateQueries({ queryKey: ["desk", "overview"] }),
      ]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export function usePatchMandate(url: string) {
  return useMandateMutation<MandatePatch>(url, vault.patch, "Mandate updated");
}

export function useSetLiquidity(url: string) {
  return useMandateMutation<LiquidityMode>(url, vault.setLiquidity, "Liquidity mode switched");
}

export function useResetMandate(url: string) {
  return useMandateMutation<void>(url, (u) => vault.reset(u), "Mandate reset to defaults");
}

/** Partner and index feeds plus market-resolved costs. 404 = the vault runs without feeds. */
export function useMarket(url: string) {
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: keys.market(url, token), queryFn: () => vault.market(url), retry: false, refetchInterval: 30_000 });
}

function useMarketMutation<TArg>(url: string, fn: (url: string, arg: TArg) => Promise<MarketView>, success: (v: MarketView, arg: TArg) => string) {
  const qc = useQueryClient();
  const token = useSetting("vaultToken");
  return useMutation({
    mutationFn: (arg: TArg) => fn(url, arg),
    onSuccess: (v, arg) => {
      qc.setQueryData(keys.market(url, token), v);
      toast.success(success(v, arg));
      return Promise.all([qc.invalidateQueries({ queryKey: ["vault", "info"] }), qc.invalidateQueries({ queryKey: ["vault", "memory"] })]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export function useObservePrice(url: string) {
  return useMarketMutation<{ feed_id: string; value: number }>(url, vault.observe, (v, a) => `${v.feeds.find((f) => f.id === a.feed_id)?.name ?? a.feed_id} price recorded`);
}

export function useResetMarket(url: string) {
  return useMarketMutation<void>(url, (u) => vault.resetMarket(u), () => "Market feeds reset to the seeded history");
}

export function useMemory(url: string) {
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: keys.memory(url, token), queryFn: () => vault.memory(url), retry: false, refetchInterval: 15_000 });
}

/** Run a what-if negotiation in the vault. Nothing is persisted anywhere. */
export function useSimulate(url: string) {
  return useMutation({
    mutationKey: ["vault", "simulate", url],
    mutationFn: (input: SimulationInput) => vault.simulate(url, input),
  });
}
