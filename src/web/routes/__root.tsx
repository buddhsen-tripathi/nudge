import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { MapTrifold } from "@phosphor-icons/react";
import { Sidebar } from "@/components/shell/sidebar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { AgentDock } from "@/features/agent/agent-dock";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout() {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col pt-14 md:pt-0">
        <div className="flex-1">
          <Outlet />
        </div>
        <AgentDock />
      </main>
    </div>
  );
}

function NotFound() {
  return (
    <div className="p-8">
      <EmptyState
        icon={MapTrifold}
        title="Page not found"
        description="This page doesn’t exist."
        action={
          <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
            Back to the season
          </Button>
        }
      />
    </div>
  );
}
