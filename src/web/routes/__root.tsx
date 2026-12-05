import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { MapTrifold } from "@phosphor-icons/react";
import { Sidebar } from "@/components/shell/sidebar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout() {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-y-auto pt-14 md:pt-0">
        <Outlet />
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
        description="This page doesn’t exist. The deal you’re after may have been removed."
        action={
          <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
            Back to Live
          </Button>
        }
      />
    </div>
  );
}
