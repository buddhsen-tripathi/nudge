import type { SignedAgreement } from "@shared/vault-api";
import { fromHex, verifyEd25519 } from "@shared/signing";
import { Check, Fingerprint, PenNib, Seal, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { TierPill } from "@/components/domain";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Hash } from "@/components/ui/hash";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { fingerprint, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TermsBody, type TitleLookup } from "./envelope-packet";

type CheckState = "pending" | "ok" | "fail" | "unsupported";

/** Re-verify the vault's Ed25519 signature in this browser (WebCrypto), independent of the desk's own check. */
function useBrowserVerify(a: SignedAgreement | null): CheckState {
  const [state, setState] = useState<CheckState>("pending");
  useEffect(() => {
    if (!a) return;
    let live = true;
    setState("pending");
    (async () => {
      try {
        await crypto.subtle.importKey("raw", fromHex(a.public_key), { name: "Ed25519" }, false, ["verify"]);
      } catch {
        if (live) setState("unsupported");
        return;
      }
      const ok = await verifyEd25519(a.public_key, a.agreement, a.signature);
      if (live) setState(ok ? "ok" : "fail");
    })();
    return () => {
      live = false;
    };
  }, [a]);
  return state;
}

export function AgreementCard({
  agreement,
  deskVerified,
  vaultKey,
  titleOf,
}: {
  agreement: SignedAgreement | null;
  deskVerified: boolean;
  vaultKey: string | null;
  titleOf: TitleLookup;
}) {
  const browser = useBrowserVerify(agreement);
  if (!agreement) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Signed agreement</CardTitle>
          <CardDescription>Ed25519, signed inside the vault.</CardDescription>
        </CardHeader>
        <CardContent>
          <EmptyState icon={Seal} title="No agreement" description="The vault signs only terms that pass its Policy Gate." className="py-8" />
        </CardContent>
      </Card>
    );
  }
  const a = agreement.agreement;
  const keyMatches = vaultKey ? vaultKey === agreement.public_key : null;
  const sigGroups = agreement.signature.match(/.{1,8}/g) ?? [];
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Signed agreement</CardTitle>
          <CardDescription>
            Ed25519 · mandate <span className="font-mono">v{a.mandate_version}</span> · verdict <span className="font-mono">{a.verdict}</span>
          </CardDescription>
        </div>
        <StatusPill status={deskVerified ? "ok" : "violation"} label={deskVerified ? "Verified" : "Unverified"} />
      </CardHeader>
      <CardContent>
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-mono text-2xl leading-none font-semibold tracking-tight tabular-nums">{usd(a.gross)}</p>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <TierPill tier={a.tier} /> {a.escrow.replace("_", " ").toLowerCase()}
          </span>
        </div>
        <div className="mt-3 rounded-md border border-border bg-muted/20 p-3">
          <TermsBody terms={a.terms} titleOf={titleOf} compact />
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <p className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              <PenNib className="size-3" /> Signature
            </p>
            <p className="mt-1.5 flex flex-wrap gap-x-1.5 gap-y-0.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
              {sigGroups.slice(0, 8).map((g, i) => (
                <span key={i} className={i % 2 ? "text-foreground" : ""}>
                  {g}
                </span>
              ))}
              {sigGroups.length > 8 && <span>…{sigGroups.length * 4}b</span>}
            </p>
          </div>
          <div>
            <p className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              <Fingerprint className="size-3" /> Vault public key
            </p>
            <div className="mt-1.5 flex items-center gap-2">
              <span className="font-mono text-xs text-foreground">{fingerprint(agreement.public_key, 6)}</span>
              <Hash value={agreement.public_key} head={8} tail={4} label="public key" className="ml-auto text-[11px]" />
            </div>
          </div>
        </div>

        <ul className="mt-4 grid gap-1.5 border-t border-border pt-3 text-xs">
          <CheckRow state={deskVerified ? "ok" : "fail"} label="Desk verified signature on receipt" />
          <CheckRow state={browser} label="Re-verified in this browser (WebCrypto)" />
          <CheckRow state={keyMatches === null ? "pending" : keyMatches ? "ok" : "fail"} label="Key matches the live vault identity" />
        </ul>
      </CardContent>
    </Card>
  );
}

function CheckRow({ state, label }: { state: CheckState; label: string }) {
  const tip = { ok: "Passed", fail: "Failed", pending: "Checking…", unsupported: "This browser has no Ed25519 in WebCrypto" }[state];
  return (
    <Tip content={tip}>
      <li className="flex items-center gap-2">
        <span
          className={cn(
            "grid size-4 place-items-center rounded-full",
            state === "ok" && "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
            state === "fail" && "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400",
            (state === "pending" || state === "unsupported") && "border border-border text-muted-foreground",
          )}
        >
          {state === "ok" ? <Check className="size-2.5" weight="bold" /> : state === "fail" ? <X className="size-2.5" weight="bold" /> : null}
        </span>
        <span className={state === "ok" ? "text-foreground" : "text-muted-foreground"}>{label}</span>
        {state === "unsupported" && <span className="ml-auto text-[10px] text-muted-foreground">n/a</span>}
      </li>
    </Tip>
  );
}
