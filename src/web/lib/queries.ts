import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PersonaInput, PersonaPatch } from "@shared/desk-api";
import { toast } from "sonner";
import { desk, errorMessage, vault, type MandatePatch, type MarketView, type SimulationInput } from "./api";
import type { SeasonScenario } from "@shared/world-api";
import { HOSTED_VAULT_URL, LOCAL_VAULT_URL, useSetting } from "./settings";

const ok = (title: string, description?: string) => toast.success(title, description ? { description } : undefined);
const fail = (e: unknown) => toast.error(errorMessage(e));

// ---------------------------------------------------------------------------
// Desk
// ---------------------------------------------------------------------------

function useDeskQuery<T>(name: string, fn: () => Promise<T>, refetchInterval: number | false = false, extra: unknown[] = []) {
  const ownerKey = useSetting("ownerKey");
  return useQuery({ queryKey: ["desk", name, ownerKey, ...extra], queryFn: fn, refetchInterval, placeholderData: keepPreviousData });
}

export const useDeskStatus = () => useDeskQuery("status", desk.status, 15_000);
export const useListings = () => useDeskQuery("listings", desk.listings);
export const useBuyers = () => useDeskQuery("buyers", desk.buyers, 15_000);
export const useNetwork = () => useDeskQuery("network", desk.network, 15_000);
export const useDeals = () => useDeskQuery("deals", desk.deals, 5_000);
export const useAudit = () => useDeskQuery("audit", desk.audit, 10_000);

export function useDeal(id: string) {
  const ownerKey = useSetting("ownerKey");
  return useQuery({
    queryKey: ["desk", "deal", ownerKey, id],
    queryFn: () => desk.deal(id),
    refetchInterval: (q) => (q.state.data?.deal.status === "NEGOTIATING" ? 3_000 : false),
  });
}

function useDeskMutation<A, R>(fn: (a: A) => Promise<R>, onDone: (r: R, a: A) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, a) => {
      onDone(r, a);
      return qc.invalidateQueries({ queryKey: ["desk"] });
    },
    onError: fail,
  });
}

export const useCreateBuyer = () => useDeskMutation((input: PersonaInput) => desk.createBuyer(input), (r) => ok(`${r.persona.name} added`));
export const useUpdateBuyer = () =>
  useDeskMutation(({ id, patch }: { id: string; patch: PersonaPatch }) => desk.updateBuyer(id, patch), (r) => ok(`${r.name} saved`));
export const useDeleteBuyer = () => useDeskMutation((id: string) => desk.deleteBuyer(id), () => ok("Buyer removed"));

// ---------------------------------------------------------------------------
// Vault (browser → vault directly; the mandate never transits the desk)
// ---------------------------------------------------------------------------

/** Where the browser talks to the simulation: override → this Worker's /api/vault when hosted → desk-reported URL → local vault. */
export function useVaultUrl(): string {
  const override = useSetting("vaultUrl");
  const status = useDeskStatus();
  return override || HOSTED_VAULT_URL || status.data?.vault.url || LOCAL_VAULT_URL;
}

function useVaultQuery<T>(name: string, fn: (url: string) => Promise<T>, refetchInterval: number | false = false) {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: ["vault", name, url, token], queryFn: () => fn(url), retry: false, refetchInterval });
}

export const useVaultInfo = () => useVaultQuery("info", vault.info, 10_000);
export const useMandate = () => useVaultQuery("mandate", vault.mandate);
/** Partner and index feeds plus market-resolved costs. 404 = the vault runs without feeds. */
export const useMarket = () => useVaultQuery("market", vault.market, 30_000);
export const useMemory = () => useVaultQuery("memory", vault.memory, 10_000);

function useVaultMutation<A, R>(fn: (url: string, a: A) => Promise<R>, onDone: (r: R, a: A) => void, refresh: string[]) {
  const qc = useQueryClient();
  const url = useVaultUrl();
  return useMutation({
    mutationFn: (a: A) => fn(url, a),
    onSuccess: (r, a) => {
      onDone(r, a);
      return Promise.all(refresh.map((k) => qc.invalidateQueries({ queryKey: ["vault", k] })));
    },
    onError: fail,
  });
}

export const usePatchMandate = () => useVaultMutation((url, p: MandatePatch) => vault.patch(url, p), (m) => ok("Mandate saved", `v${m.version}`), ["mandate", "info", "market"]);
export const useResetMandate = () => useVaultMutation((url, _: void) => vault.reset(url), () => ok("Mandate reset to defaults"), ["mandate", "info", "market"]);
export const useObservePrice = () =>
  useVaultMutation(
    (url, obs: { feed_id: string; value: number }) => vault.observe(url, obs),
    (v: MarketView, a) => ok(`${v.feeds.find((f) => f.id === a.feed_id)?.name ?? a.feed_id} recorded`),
    ["market", "memory", "info"],
  );
export const useResetMarket = () => useVaultMutation((url, _: void) => vault.resetMarket(url), () => ok("Feeds reset to seeded history"), ["market", "info"]);
export const useFlushMemory = () => useVaultMutation((url, _: void) => vault.flushMemory(url), () => ok("Memory flushed"), ["memory"]);

export function useRecall() {
  const url = useVaultUrl();
  return useMutation({ mutationFn: (q: { buyer_id: string; group_id?: string | null; listing_title?: string }) => vault.recall(url, q), onError: fail });
}

/** The preset supply-chain world and its default scenario. */
export const useWorld = () => useVaultQuery("world", vault.world);

/** Run the whole season for a scenario. Pure and deterministic, so results cache per scenario. */
export function useSeasonRun(scenario: SeasonScenario | null) {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({
    queryKey: ["vault", "season", url, token, scenario],
    queryFn: () => vault.season(url, scenario!),
    enabled: scenario !== null,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** Stored live runs (newest first) and the id of one in progress. */
export const useRuns = () => useVaultQuery("runs", vault.runs, 15_000);

/** One stored live run. Immutable once stored. */
export function useRunResult(id: string | null) {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: ["vault", "run", url, token, id], queryFn: () => vault.run(url, id!), enabled: !!id, staleTime: Number.POSITIVE_INFINITY, retry: false });
}

/** Per-party Cognee memory and the prior-season seeding job (polled while seeding). */
export function useWorldMemory() {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({
    queryKey: ["vault", "world-memory", url, token],
    queryFn: () => vault.worldMemory(url),
    retry: false,
    refetchInterval: (q) => (q.state.data?.seed?.status === "running" ? 4_000 : 30_000),
  });
}

export function useSeedMemory() {
  const url = useVaultUrl();
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => vault.seedMemory(url), onSuccess: () => qc.invalidateQueries({ queryKey: ["vault", "world-memory"] }), onError: fail });
}

/** Recent real-world news per input index (You.com), cached for an hour on the vault. */
export function useHeadlines() {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: ["vault", "headlines", url, token], queryFn: () => vault.headlines(url), staleTime: 30 * 60_000, retry: false });
}

/** A party's knowledge graph in Cognee. */
export function useMemoryGraph(party: string | null) {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  return useQuery({ queryKey: ["vault", "memory-graph", url, token, party], queryFn: () => vault.memoryGraph(url, party!), enabled: !!party, staleTime: 60_000, retry: false });
}

/** Run a what-if negotiation in the vault. Nothing is persisted anywhere. */
export function useSimulate() {
  const url = useVaultUrl();
  return useMutation({ mutationFn: (input: SimulationInput) => vault.simulate(url, input) });
}
