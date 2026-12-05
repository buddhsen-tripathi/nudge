import { ArrowCounterClockwise, Key } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { setSetting, SETTING_DEFAULTS, useSetting, type SettingKey } from "@/lib/settings";
import { cn } from "@/lib/utils";

const FIELDS: Array<{ key: SettingKey; label: string; hint: string; placeholder?: string }> = [
  { key: "ownerKey", label: "Desk owner key", hint: "Sent as x-owner-key to the desk Worker." },
  { key: "vaultToken", label: "Vault owner token", hint: "Sent as x-vault-owner-token, straight to your vault." },
  { key: "vaultUrl", label: "Vault URL override", hint: "Blank uses the URL the desk reports.", placeholder: "auto (from desk)" },
];

/** Sidebar-footer row that opens the owner credentials form. */
export function SettingsPopover({ collapsed }: { collapsed?: boolean }) {
  const ownerKey = useSetting("ownerKey");
  const vaultToken = useSetting("vaultToken");
  const vaultUrl = useSetting("vaultUrl");
  const current: Record<SettingKey, string> = { ownerKey, vaultToken, vaultUrl };
  const [draft, setDraft] = useState(current);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) setDraft({ ownerKey, vaultToken, vaultUrl });
  }, [open, ownerKey, vaultToken, vaultUrl]);

  const dirty = FIELDS.some((f) => draft[f.key] !== current[f.key]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        title={collapsed ? "Owner credentials" : undefined}
        className={cn(
          "inline-flex h-9 w-full items-center gap-3 rounded-sm px-3 py-2.5 text-sm text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:bg-sidebar-accent",
          collapsed && "justify-center px-0",
        )}
      >
        <Key className="h-4 w-4 shrink-0" />
        {!collapsed && <span>Owner credentials</span>}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={12}>
        <PopoverTitle className="font-serif text-base font-medium">Owner credentials</PopoverTitle>
        <PopoverDescription className="mt-1 text-xs text-muted-foreground">Stored only in this browser. The vault token never goes to the desk.</PopoverDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            for (const f of FIELDS) setSetting(f.key, draft[f.key].trim());
            setOpen(false);
          }}
        >
          {FIELDS.map((f) => (
            <label key={f.key} className="block">
              <span className="text-xs font-medium text-foreground">{f.label}</span>
              <Input
                className="mt-1 h-8 font-mono text-xs"
                type={f.key === "vaultUrl" ? "url" : "text"}
                spellCheck={false}
                autoComplete="off"
                placeholder={f.placeholder ?? SETTING_DEFAULTS[f.key]}
                value={draft[f.key]}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              />
              <span className="mt-1 block text-[11px] text-muted-foreground">{f.hint}</span>
            </label>
          ))}
          <div className="flex items-center justify-between pt-1">
            <Button type="button" variant="ghost" size="xs" onClick={() => setDraft({ ...SETTING_DEFAULTS })}>
              <ArrowCounterClockwise className="h-3.5 w-3.5" /> Dev defaults
            </Button>
            <Button type="submit" size="sm" disabled={!dirty}>
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
