/**
 * Desk HTTP API (Hono on Cloudflare Workers). See src/shared/desk-api.ts for
 * the endpoint list and response types.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import type { z } from "zod";
import { PersonaInput, PersonaPatch } from "../shared/desk-api.ts";
import type { DeskEnv } from "./db.ts";
import { withDb } from "./db.ts";
import type { VaultPort } from "./desk.ts";
import { Desk, DeskError } from "./desk.ts";
import { vaultInfo, vaultRound } from "./vault-client.ts";
import { worldApp } from "./world.ts";

type AppEnv = { Bindings: DeskEnv };

/** Lets tests swap the HTTP vault for an in-process one. */
export type VaultFactory = (env: DeskEnv) => VaultPort;
export const httpVault: VaultFactory = (env) => ({
  url: env.VAULT_URL,
  info: () => vaultInfo(env),
  round: (req) => vaultRound(env, req),
});

/** Unset secrets never match (a missing key is a 401, not a crash). */
function constantTimeEqual(a: string | undefined, b: string | undefined) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function createApp(vaultFactory: VaultFactory = httpVault) {
  const app = new Hono<AppEnv>();

  // Without a database (the hosted simulation-only deploy) the desk routes answer 503 instead of touching Mongo.
  const withDesk = <T>(c: Context<AppEnv>, fn: (desk: Desk) => Promise<T>) => {
    if (!c.env.MONGODB_URI) throw new DeskError(503, "DESK_OFFLINE", "the desk database is not configured on this deployment");
    return withDb(
      c.env,
      async (cols) => {
        const desk = new Desk(cols, vaultFactory(c.env), c.env.SELLER_ID ?? "seller_northwind");
        await desk.ensureSeeded();
        return fn(desk);
      },
      safeExecutionCtx(c),
    );
  };

  app.onError((error, c) => {
    if (error instanceof DeskError) return c.json({ error: error.code, message: error.message }, error.status as 400);
    console.error(JSON.stringify({ level: "error", path: c.req.path, message: error instanceof Error ? error.message : String(error) }));
    const vaultDown = error instanceof Error && error.name === "VaultUnavailable";
    return c.json({ error: vaultDown ? "VAULT_UNAVAILABLE" : "INTERNAL", message: error instanceof Error ? error.message : "internal error" }, vaultDown ? 503 : 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, service: "nudge-desk" }));

  // The supply-chain simulation (same API as the Node vault's /owner/world/*), behind its own owner token.
  app.route("/api/vault", worldApp() as unknown as Hono<AppEnv>);

  // ---------------------------------------------------------------------------
  // Public buyer-agent protocol
  // ---------------------------------------------------------------------------
  const v1 = new Hono<AppEnv>();
  const buyerKey = (c: Context<AppEnv>) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? null;

  v1.get("/listings", (c) => withDesk(c, async (desk) => c.json(await desk.listings())));

  v1.post("/deals", (c) =>
    withDesk(c, async (desk) => {
      const b = await desk.authenticateBuyer(buyerKey(c));
      const body = (await c.req.json().catch(() => null)) as { listing_id?: unknown } | null;
      return c.json(await desk.openDeal(b, body?.listing_id), 201);
    }),
  );

  v1.post("/deals/:id/envelopes", (c) =>
    withDesk(c, async (desk) => {
      const b = await desk.authenticateBuyer(buyerKey(c));
      const raw = await c.req.text();
      const reply = await desk.submitEnvelope(b, c.req.param("id"), raw);
      return c.json(reply, reply.status === "TERMINATED" ? 422 : 200);
    }),
  );

  v1.get("/deals/:id", (c) =>
    withDesk(c, async (desk) => {
      const b = await desk.authenticateBuyer(buyerKey(c));
      return c.json(await desk.buyerDealView(b, c.req.param("id")));
    }),
  );

  app.route("/api/v1", v1);

  // ---------------------------------------------------------------------------
  // Seller owner console
  // ---------------------------------------------------------------------------
  const owner = new Hono<AppEnv>();
  owner.use("*", async (c, next) => {
    if (!constantTimeEqual(c.req.header("x-owner-key"), c.env.OWNER_KEY)) return c.json({ error: "UNAUTHENTICATED", message: "owner key required" }, 401);
    return next();
  });

  const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>) => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      throw new DeskError(400, "BAD_REQUEST", i ? `${i.path.map(String).join(".") || "(body)"}: ${i.message}` : "invalid body");
    }
    return parsed.data;
  };

  owner.get("/status", (c) => withDesk(c, async (desk) => c.json(await desk.status())));
  owner.get("/listings", (c) => withDesk(c, async (desk) => c.json(await desk.listings())));
  owner.get("/buyers", (c) => withDesk(c, async (desk) => c.json(await desk.personas())));
  owner.post("/buyers", (c) => withDesk(c, async (desk) => c.json(await desk.createPersona(await body(c, PersonaInput)), 201)));
  owner.patch("/buyers/:id", (c) => withDesk(c, async (desk) => c.json(await desk.updatePersona(c.req.param("id"), await body(c, PersonaPatch)))));
  owner.delete("/buyers/:id", (c) =>
    withDesk(c, async (desk) => {
      await desk.deletePersona(c.req.param("id"));
      return c.json({ ok: true });
    }),
  );
  owner.get("/network", (c) => withDesk(c, async (desk) => c.json(await desk.network())));
  owner.get("/deals", (c) => withDesk(c, async (desk) => c.json(await desk.deals())));
  owner.get("/deals/:id", (c) => withDesk(c, async (desk) => c.json(await desk.dealDetail(c.req.param("id")))));
  owner.get("/audit", (c) => withDesk(c, async (desk) => c.json(await desk.audit())));
  app.route("/api/owner", owner);

  app.all("/api/*", (c) => c.json({ error: "NOT_FOUND", message: "no such endpoint" }, 404));
  return app;
}

function safeExecutionCtx(c: Context<AppEnv>) {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}
