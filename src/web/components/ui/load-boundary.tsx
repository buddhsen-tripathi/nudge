import type { ErrorComponentProps } from "@tanstack/react-router";
import { Key, PlugsConnected, WarningCircle } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";

/** Standard loading / error wrapper so every page handles async the same way (ab1 LoadBoundary). */
export function LoadBoundary({
  loading,
  error,
  onRetry,
  skeleton,
  children,
}: {
  loading: boolean;
  error: unknown;
  onRetry?: () => void;
  skeleton?: ReactNode;
  children: ReactNode;
}) {
  if (error) return <DeskError error={error} onRetry={onRetry} />;
  if (loading) {
    return (
      <>
        {skeleton ?? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
        )}
      </>
    );
  }
  return <>{children}</>;
}

export function DeskError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const api = error instanceof ApiError ? error : null;
  const auth = api?.isAuth;
  return (
    <EmptyState
      icon={auth ? Key : api?.isNetwork ? PlugsConnected : WarningCircle}
      title={auth ? "Owner key rejected" : "Could not reach the desk API"}
      description={
        auth ? (
          <>The owner key in this browser doesn’t match the desk’s <code className="font-mono text-foreground">OWNER_KEY</code>. Update it under Owner credentials in the sidebar.</>
        ) : (
          <>
            {errorMessage(error)}. Make sure the Worker is running (<code className="font-mono text-foreground">pnpm dev</code>) with MongoDB reachable.
          </>
        )
      }
      action={
        onRetry ? (
          <Button variant="outline" onClick={onRetry}>
            Retry
          </Button>
        ) : undefined
      }
    />
  );
}

export function RouteError({ error, reset }: ErrorComponentProps) {
  return (
    <div className="p-8">
      <DeskError error={error} onRetry={reset} />
    </div>
  );
}
