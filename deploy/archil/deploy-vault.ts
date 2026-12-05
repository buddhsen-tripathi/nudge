/**
 * Deploy the seller's private vault into an Archil sandbox.
 *
 *   ARCHIL_API_KEY=... ARCHIL_REGION=aws-us-east-1 \
 *   VAULT_DESK_TOKEN=... VAULT_OWNER_TOKEN=... VAULT_ALLOWED_ORIGINS=https://nudge.<you>.workers.dev \
 *   OPENROUTER_API_KEY=...            # or CODER_AI_GATEWAY_URL + CODER_SESSION_TOKEN
 *   COGNEE_URL=... COGNEE_API_KEY=... [COGNEE_TENANT_ID=...]   # optional negotiation memory
 *   pnpm deploy:vault [--private] [--recreate]
 *
 * What it does:
 *  1. Bundles src/vault/main.ts (+ src/shared) into one ESM file. The sandbox
 *     needs no npm install and no package-registry egress.
 *  2. Creates (or reuses) a sandbox labelled app=nudge-vault with a
 *     deny-by-default egress firewall. The only allowed hosts are openrouter.ai
 *     and, if memory is configured, the seller's Cognee Cloud tenant. Both
 *     credentials are injected by Archil's egress proxy, so no key ever exists
 *     inside the sandbox:
 *       - OPENROUTER_API_KEY set  → Authorization header brokered to openrouter.ai
 *       - CODER_AI_GATEWAY_URL set → requests to openrouter.ai are forwarded to the
 *         Coder AI Gateway with the Coder session token injected (model governance:
 *         usage, audit and model allowlists enforced by Coder).
 *  3. Uploads the bundle and runs it as a supervised `archil services` service.
 *  4. Exposes the port publicly (the vault still enforces its own desk/owner tokens),
 *     or with --private mints a port token the desk sends as X-Archil-Token.
 *  5. Prints the values to put in wrangler secrets / vars.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Sandbox, SandboxEgressRule } from "disk";
import { configure, createSandbox, listSandboxes } from "disk";
import type { VaultInfo } from "../../src/shared/vault-api.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const args = new Set(process.argv.slice(2));
const env = process.env;

const NAME = env.VAULT_SANDBOX_NAME ?? "nudge-vault";
const PORT = 8788;
const APP_DIR = "/opt/nudge";

function need(key: string): string {
  const v = env[key];
  if (!v) {
    console.error(`Missing ${key}.`);
    process.exit(1);
  }
  return v;
}

function token(key: string): string {
  const v = env[key];
  if (v && !v.startsWith("dev-")) return v;
  const generated = randomBytes(24).toString("base64url");
  console.warn(`${key} not set (or a dev token); generated one. Save it, it is printed once below.`);
  return generated;
}

configure({ apiKey: need("ARCHIL_API_KEY"), region: env.ARCHIL_REGION ?? "aws-us-east-1" });

const deskToken = token("VAULT_DESK_TOKEN");
const ownerToken = token("VAULT_OWNER_TOKEN");

// ---- 1. bundle ------------------------------------------------------------
console.log("› bundling vault");
const bundle = await build({
  entryPoints: [join(root, "src/vault/main.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
  minify: false,
  legalComments: "none",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const code = bundle.outputFiles[0]!.contents;
console.log(`  ${(code.byteLength / 1024).toFixed(0)} KiB`);

// ---- 2. firewall + sandbox --------------------------------------------------
const egressRules: SandboxEgressRule[] = [];
const vaultEnv: Record<string, string> = {
  NODE_ENV: "production",
  VAULT_PORT: String(PORT),
  VAULT_DATA_DIR: `${APP_DIR}/data`,
  VAULT_DESK_TOKEN: deskToken,
  VAULT_OWNER_TOKEN: ownerToken,
  VAULT_ALLOWED_ORIGINS: env.VAULT_ALLOWED_ORIGINS ?? "http://localhost:5173",
};
if (env.NUDGE_MODEL) vaultEnv.NUDGE_MODEL = env.NUDGE_MODEL;
if (env.NUDGE_STRATEGIST) vaultEnv.NUDGE_STRATEGIST = env.NUDGE_STRATEGIST;

if (env.CODER_AI_GATEWAY_URL && env.CODER_SESSION_TOKEN) {
  // The SDK posts to https://openrouter.ai/chat/completions; Archil forwards it to
  // <gateway>/chat/completions with the Coder token, so Coder governs every call.
  egressRules.push({
    target: "openrouter.ai",
    forward_url: env.CODER_AI_GATEWAY_URL.replace(/\/$/, ""),
    transform: { headers: { Authorization: `Bearer ${env.CODER_SESSION_TOKEN}` } },
  });
  Object.assign(vaultEnv, { NUDGE_LLM_BROKERED: "1", OPENROUTER_BASE_URL: "https://openrouter.ai" });
  console.log("› LLM route: archil egress → Coder AI Gateway (token brokered)");
} else if (env.OPENROUTER_API_KEY) {
  egressRules.push({ target: "openrouter.ai", transform: { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` } } });
  Object.assign(vaultEnv, { NUDGE_LLM_BROKERED: "1", OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1" });
  console.log("› LLM route: archil egress → OpenRouter (key brokered, never in the sandbox)");
} else {
  vaultEnv.NUDGE_STRATEGIST = "deterministic";
  console.log("› LLM route: none (deterministic strategist, zero egress)");
}

if (env.COGNEE_URL && env.COGNEE_API_KEY) {
  // Negotiation memory: the X-Api-Key header is added by the egress proxy, never stored in the sandbox.
  const cogneeHost = new URL(env.COGNEE_URL).host;
  egressRules.push({
    target: cogneeHost,
    transform: { headers: { "X-Api-Key": env.COGNEE_API_KEY, ...(env.COGNEE_TENANT_ID ? { "X-Tenant-Id": env.COGNEE_TENANT_ID } : {}) } },
  });
  Object.assign(vaultEnv, { COGNEE_URL: env.COGNEE_URL, COGNEE_KEY_BROKERED: "1", ...(env.COGNEE_TENANT_ID ? { COGNEE_TENANT_ID: env.COGNEE_TENANT_ID } : {}) });
  console.log(`› memory: archil egress → Cognee Cloud ${cogneeHost} (key brokered, never in the sandbox)`);
} else {
  console.log("› memory: off (set COGNEE_URL and COGNEE_API_KEY to enable)");
}

let sandbox: Sandbox | undefined = (await listSandboxes({ labels: { app: "nudge-vault" }, name: NAME }))[0];
if (sandbox && args.has("--recreate")) {
  console.log(`› deleting existing sandbox ${sandbox.id}`);
  await sandbox.delete();
  sandbox = undefined;
}
const network = { egress: { default: "deny" as const, allow: egressRules } };
if (!sandbox) {
  console.log(`› creating sandbox ${NAME}`);
  sandbox = await createSandbox({
    name: NAME,
    baseImage: "node:24-bookworm-slim",
    vcpuCount: 1,
    memSizeMiB: 1024,
    idleTtlSeconds: 0, // a service: never pause on idle
    labels: { app: "nudge-vault" },
    network,
  });
} else {
  console.log(`› reusing sandbox ${sandbox.id} (${sandbox.status})`);
  if (sandbox.status !== "running") sandbox = await sandbox.start();
  await sandbox.updateNetwork(network);
}
vaultEnv.ARCHIL_SANDBOX_ID = sandbox.id;

async function sh(cmd: string, allowFail = false): Promise<string> {
  const r = await sandbox!.exec(cmd, { timeoutSeconds: 60 });
  if (r.exitCode !== 0 && !allowFail) throw new Error(`\`${cmd}\` failed (${r.exitCode}): ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

// ---- 3. upload + service -----------------------------------------------------
console.log("› uploading bundle");
await sh(`mkdir -p ${APP_DIR}/data && chmod 700 ${APP_DIR}/data`);
await sandbox.files.uploadFile(code, `${APP_DIR}/vault.mjs`, { mode: 0o644 });
const envFile = Object.entries(vaultEnv).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") + "\n";
await sandbox.files.uploadFile(new TextEncoder().encode(envFile), `${APP_DIR}/vault.env`, { mode: 0o600 });
await sandbox.files.uploadFile(await readFile(join(root, "package.json")), `${APP_DIR}/package.json`, { mode: 0o644 });

console.log("› (re)starting supervised service");
await sh(`archil services delete ${NAME}`, true);
await sh(`archil services create ${NAME} --tcp-port ${PORT} -- node --env-file=${APP_DIR}/vault.env ${APP_DIR}/vault.mjs`);

let healthy = false;
for (let i = 0; i < 20 && !healthy; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const out = await sh(`node -e "fetch('http://127.0.0.1:${PORT}/health').then(r=>r.text()).then(console.log,()=>process.exit(1))"`, true);
  healthy = out.includes('"ok":true');
}
if (!healthy) {
  console.error("vault did not become healthy; service status:");
  console.error(await sh(`archil services list`, true));
  process.exit(1);
}

// ---- 4. ingress ----------------------------------------------------------------
let vaultUrl: string;
let portToken: string | null = null;
if (args.has("--private")) {
  const t = await sandbox.createPortToken(PORT, { ttl: "8760h" });
  vaultUrl = `https://${t.hostname}`;
  portToken = t.token;
} else {
  vaultUrl = `https://${await sandbox.exposePort(PORT)}`;
}
const info = (await fetch(`${vaultUrl}/info`, { headers: portToken ? { "X-Archil-Token": portToken } : {} })
  .then((r) => r.json())
  .catch(() => null)) as VaultInfo | null;

console.log(`
✓ vault running in Archil sandbox ${sandbox.id}
  ${vaultUrl}
  ${info ? `signing key ${info.public_key.slice(0, 24)}…  model route ${info.model_route} (${info.model})` : "(could not read /info from here)"}

Configure the desk Worker:
  wrangler.jsonc vars  → "VAULT_URL": "${vaultUrl}"
  pnpm wrangler secret put VAULT_DESK_TOKEN   # ${deskToken}
${portToken ? `  pnpm wrangler secret put ARCHIL_PORT_TOKEN  # ${portToken}\n` : ""}
Owner console (vault settings in the UI):
  vault URL   ${vaultUrl}
  owner token ${ownerToken}
${portToken ? "  (--private: the browser cannot reach the vault directly; use `npx archil sandbox forward " + NAME + " " + PORT + "`)\n" : ""}`);
