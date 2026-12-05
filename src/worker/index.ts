/**
 * Nudge desk Worker. Serves the public buyer-agent protocol and the owner
 * console API under /api; everything else is the React app (static assets,
 * wrangler.jsonc `assets`).
 */
import { createApp, httpVault } from "./app.ts";
import type { DeskEnv } from "./db.ts";
import { withDb } from "./db.ts";
import { Desk } from "./desk.ts";

const app = createApp();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return app.fetch(request, env, ctx);
    return env.ASSETS.fetch(request);
  },

  /** Cron (wrangler.jsonc `triggers`): B2B negotiations run for weeks, so lapsed quotes are flagged on a schedule. */
  async scheduled(_controller, env, ctx) {
    // Deployed for the simulation alone there is no desk database: nothing to expire.
    if (!env.MONGODB_URI) return;
    ctx.waitUntil(
      withDb(env, async (cols) => {
        const { expired } = await new Desk(cols, httpVault(env), env.SELLER_ID ?? "seller_northwind").expireQuotes();
        if (expired.length) console.log(JSON.stringify({ level: "info", event: "quotes_expired", deals: expired }));
      }),
    );
  },
} satisfies ExportedHandler<DeskEnv & { ASSETS: Fetcher }>;
