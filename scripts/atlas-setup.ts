/**
 * Provision MongoDB Atlas for Nudge and migrate the desk schema. Idempotent: safe to re-run.
 *
 *   MONGO_ATLAS_PUBLIC_KEY=abcdefgh MONGO_ATLAS_API_KEY=<private key> pnpm db:atlas [--ip-only] [--no-env]
 *
 * Uses an Atlas programmatic API key (HTTP digest auth: public key + private key) to:
 *   1. find or create the project "nudge" (ATLAS_PROJECT) in the key's organization (ATLAS_ORG_ID to pick one)
 *   2. find or create a free M0 cluster "nudge" (ATLAS_CLUSTER, ATLAS_REGION, default AWS US_EAST_1)
 *   3. open the IP access list: 0.0.0.0/0 because Cloudflare Workers have no fixed egress IPs
 *      (--ip-only restricts it to this machine's public IP, for local development only)
 *   4. create or rotate the database user "nudge-desk" (readWrite on the nudge database only)
 *   5. run the schema migrations (scripts/migrations.ts) and seed the catalog
 *   6. write MONGODB_URI into .dev.vars (unless --no-env) and print the wrangler secret command
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { MongoClient } from "mongodb";
import { migrate } from "./migrations.ts";

const env = process.env;
const args = new Set(process.argv.slice(2));
const PUBLIC_KEY = env.MONGO_ATLAS_PUBLIC_KEY ?? env.ATLAS_PUBLIC_KEY;
const PRIVATE_KEY = env.MONGO_ATLAS_API_KEY ?? env.MONGO_ATLAS_PRIVATE_KEY ?? env.ATLAS_PRIVATE_KEY;
const PROJECT = env.ATLAS_PROJECT ?? "nudge";
const CLUSTER = env.ATLAS_CLUSTER ?? "nudge";
const REGION = env.ATLAS_REGION ?? "US_EAST_1";
const DB_USER = "nudge-desk";
const DB_NAME = env.MONGODB_DB ?? "nudge";
const BASE = "https://cloud.mongodb.com";

if (!PUBLIC_KEY || !PRIVATE_KEY) {
  console.error(
    "Need an Atlas programmatic API key pair:\n" +
      "  MONGO_ATLAS_PUBLIC_KEY  (8 characters, shown in Atlas → Organization → Access Manager → API Keys)\n" +
      "  MONGO_ATLAS_API_KEY     (the private key)\n" +
      "The key needs the Organization Project Creator role (or Project Owner on an existing project).",
  );
  process.exit(1);
}

// ---- Atlas Admin API over HTTP digest auth ------------------------------------
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

function digestHeader(challenge: string, method: string, uri: string): string {
  const field = (k: string) => new RegExp(`${k}="?([^",]+)"?`).exec(challenge)?.[1] ?? "";
  const realm = field("realm");
  const nonce = field("nonce");
  const qop = "auth";
  const nc = "00000001";
  const cnonce = randomBytes(8).toString("hex");
  const ha1 = md5(`${PUBLIC_KEY}:${realm}:${PRIVATE_KEY}`);
  const ha2 = md5(`${method}:${uri}`);
  const response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
  return `Digest username="${PUBLIC_KEY}", realm="${realm}", nonce="${nonce}", uri="${uri}", qop=${qop}, nc=${nc}, cnonce="${cnonce}", response="${response}", algorithm=MD5`;
}

class AtlasError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function atlas<T>(method: string, path: string, body?: unknown, version = "2023-01-01"): Promise<T> {
  const uri = `/api/atlas/v2${path}`;
  const init = (auth?: string): RequestInit => ({
    method,
    headers: {
      accept: `application/vnd.atlas.${version}+json`,
      ...(body === undefined ? {} : { "content-type": `application/vnd.atlas.${version}+json` }),
      ...(auth ? { authorization: auth } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const challenge = await fetch(BASE + uri, init());
  let res = challenge;
  if (challenge.status === 401) {
    const header = challenge.headers.get("www-authenticate") ?? "";
    await challenge.arrayBuffer();
    res = await fetch(BASE + uri, init(digestHeader(header, method, uri)));
  }
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) throw new AtlasError(res.status, String(json.errorCode ?? res.status), String(json.detail ?? text.slice(0, 300)));
  return json as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = (s: string) => console.log(`\x1b[36m›\x1b[0m ${s}`);
const done = (s: string) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);

// ---- 1. organization + project -------------------------------------------------
step("authenticating");
const orgs = await atlas<{ results: Array<{ id: string; name: string }> }>("GET", "/orgs").catch((e: unknown) => {
  if (e instanceof AtlasError && e.status === 401) {
    console.error("Atlas rejected the key pair (401). Check MONGO_ATLAS_PUBLIC_KEY matches MONGO_ATLAS_API_KEY, and that this machine's IP is on the key's API access list.");
    process.exit(1);
  }
  throw e;
});
const org = env.ATLAS_ORG_ID ? orgs.results.find((o) => o.id === env.ATLAS_ORG_ID) : orgs.results[0];
if (!org) throw new Error("The API key has no organization access.");
done(`organization ${org.name} (${org.id})`);

step(`project "${PROJECT}"`);
let groupId: string;
try {
  groupId = (await atlas<{ id: string }>("GET", `/groups/byName/${encodeURIComponent(PROJECT)}`)).id;
  done(`exists (${groupId})`);
} catch (e) {
  if (!(e instanceof AtlasError && e.status === 404)) throw e;
  groupId = (await atlas<{ id: string }>("POST", "/groups", { name: PROJECT, orgId: org.id })).id;
  done(`created (${groupId})`);
}

// ---- 2. cluster -------------------------------------------------------------------
interface Cluster {
  stateName: string;
  connectionStrings?: { standardSrv?: string };
  mongoDBVersion?: string;
}
const CLUSTER_API = "2024-08-05";
step(`cluster "${CLUSTER}"`);
let cluster: Cluster;
try {
  cluster = await atlas<Cluster>("GET", `/groups/${groupId}/clusters/${CLUSTER}`, undefined, CLUSTER_API);
  done(`exists (${cluster.stateName})`);
} catch (e) {
  if (!(e instanceof AtlasError && e.status === 404)) throw e;
  cluster = await atlas<Cluster>(
    "POST",
    `/groups/${groupId}/clusters`,
    {
      name: CLUSTER,
      clusterType: "REPLICASET",
      replicationSpecs: [
        {
          regionConfigs: [
            { providerName: "TENANT", backingProviderName: "AWS", regionName: REGION, priority: 7, electableSpecs: { instanceSize: "M0" } },
          ],
        },
      ],
      terminationProtectionEnabled: false,
      tags: [{ key: "app", value: "nudge" }],
    },
    CLUSTER_API,
  );
  done(`creating free M0 in AWS ${REGION}`);
}

// ---- 3. network access ------------------------------------------------------------
step("IP access list");
const myIp = (await fetch("https://api.ipify.org").then((r) => r.text())).trim();
const entries = args.has("--ip-only")
  ? [{ ipAddress: myIp, comment: "nudge: setup machine" }]
  : [
      { cidrBlock: "0.0.0.0/0", comment: "nudge desk: Cloudflare Workers have no fixed egress IPs" },
      { ipAddress: myIp, comment: "nudge: setup machine" },
    ];
await atlas("POST", `/groups/${groupId}/accessList`, entries);
done(entries.map((e) => ("cidrBlock" in e ? e.cidrBlock : e.ipAddress)).join(", "));

// ---- 4. database users ------------------------------------------------------------
// The desk gets readWrite on its database only, so it cannot drop validators or indexes.
// Migrations run as a separate short-lived user (dbAdmin), which is deleted afterwards and
// expires on its own within the hour if this script dies first.
async function upsertUser(username: string, roles: Array<{ roleName: string; databaseName: string }>, deleteAfterDate?: string) {
  const password = randomBytes(24).toString("base64url");
  const user = { databaseName: "admin", username, password, roles, scopes: [{ name: CLUSTER, type: "CLUSTER" }], ...(deleteAfterDate ? { deleteAfterDate } : {}) };
  try {
    await atlas("POST", `/groups/${groupId}/databaseUsers`, user);
    return { password, created: true };
  } catch (e) {
    if (!(e instanceof AtlasError && e.status === 409)) throw e;
    const { databaseName: _db, username: _u, ...patch } = user;
    await atlas("PATCH", `/groups/${groupId}/databaseUsers/admin/${username}`, patch);
    return { password, created: false };
  }
}
step(`database user "${DB_USER}" (readWrite on ${DB_NAME})`);
const app = await upsertUser(DB_USER, [{ roleName: "readWrite", databaseName: DB_NAME }]);
const password = app.password;
done(app.created ? "created" : "existed, password rotated");
const MIGRATOR = "nudge-migrator";
step(`temporary user "${MIGRATOR}" (dbAdmin on ${DB_NAME}, for migrations only)`);
const migrator = await upsertUser(
  MIGRATOR,
  [
    { roleName: "readWrite", databaseName: DB_NAME },
    { roleName: "dbAdmin", databaseName: DB_NAME },
  ],
  new Date(Date.now() + 60 * 60_000).toISOString(),
);
done("created, expires in 1 hour");

// ---- wait for the cluster ------------------------------------------------------------
step("waiting for the cluster to be ready (a new M0 takes 1-5 minutes)");
const started = Date.now();
while (cluster.stateName !== "IDLE" || !cluster.connectionStrings?.standardSrv) {
  if (Date.now() - started > 15 * 60_000) throw new Error(`cluster still ${cluster.stateName} after 15 minutes`);
  await sleep(10_000);
  cluster = await atlas<Cluster>("GET", `/groups/${groupId}/clusters/${CLUSTER}`, undefined, CLUSTER_API);
  process.stdout.write(`  ${cluster.stateName} ${Math.round((Date.now() - started) / 1000)}s\r`);
}
done(`IDLE · MongoDB ${cluster.mongoDBVersion ?? "?"}`);

const host = cluster.connectionStrings.standardSrv.replace("mongodb+srv://", "");
const uriFor = (user: string, pass: string) => `mongodb+srv://${user}:${encodeURIComponent(pass)}@${host}/?retryWrites=true&w=majority&appName=nudge`;
const uri = uriFor(DB_USER, password);

// ---- 5. migrate ------------------------------------------------------------------------
step("migrating schema");
// A just-created user and access-list entry can take a few seconds to propagate.
async function connect(u: string): Promise<MongoClient> {
  for (let attempt = 1; ; attempt++) {
    const client = new MongoClient(u, { serverSelectionTimeoutMS: 10_000 });
    try {
      await client.connect();
      await client.db(DB_NAME).command({ ping: 1 });
      return client;
    } catch (e) {
      await client.close().catch(() => undefined);
      if (attempt >= 12) throw e;
      await sleep(5_000);
    }
  }
}
const admin = await connect(uriFor(MIGRATOR, migrator.password));
try {
  for (const line of await migrate(admin.db(DB_NAME))) done(line);
} finally {
  await admin.close();
  await atlas("DELETE", `/groups/${groupId}/databaseUsers/admin/${MIGRATOR}`).catch(() => undefined);
}
done(`removed "${MIGRATOR}"`);

step("verifying the desk user");
const desk = await connect(uri);
try {
  const listings = await desk.db(DB_NAME).collection("listings").countDocuments();
  const denied = await desk
    .db(DB_NAME)
    .command({ collMod: "deals", validator: {} })
    .then(() => false)
    .catch(() => true);
  done(`${DB_USER} reads ${listings} listings; altering validators ${denied ? "denied (least privilege)" : "ALLOWED, check roles"}`);
} finally {
  await desk.close();
}

// ---- 6. configuration -------------------------------------------------------------------
if (!args.has("--no-env")) {
  const path = ".dev.vars";
  const current = await readFile(path, "utf8").catch(() => "");
  const lines = current.split("\n");
  const i = lines.findIndex((l) => l.startsWith("MONGODB_URI="));
  const line = `MONGODB_URI=${uri}`;
  if (i >= 0) {
    if (!lines[i]!.includes(".mongodb.net")) lines.splice(i, 0, `# local: ${lines[i]}`), lines[i + 1] = line;
    else lines[i] = line;
  } else lines.push(line);
  await writeFile(path, lines.join("\n"), { mode: 0o600 });
  done(`${path}: MONGODB_URI now points at Atlas (the previous local URI is kept as a comment)`);
}

console.log(`
\x1b[32mAtlas is ready.\x1b[0m  project ${PROJECT} (${groupId}) · cluster ${CLUSTER} · database ${DB_NAME} · user ${DB_USER}

Deployed Worker:  pnpm db:secret     # pipes MONGODB_URI from .dev.vars into \`wrangler secret put MONGODB_URI\`
`);
