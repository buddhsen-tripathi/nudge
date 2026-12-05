/**
 * The vault's Ed25519 signing key. Generated on first boot and kept on the
 * sandbox's persistent Archil disk; only the public half ever leaves.
 * The desk refuses to move a deal to POLICY_VERIFIED without this signature.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, toHex } from "../shared/signing.ts";

export interface VaultSigner {
  publicKeyHex: string;
  sign(payload: unknown): Promise<string>;
}

export async function loadSigner(dataDir: string): Promise<VaultSigner> {
  const path = join(dataDir, "keys", "ed25519.jwk.json");
  let pair: CryptoKeyPair;
  try {
    const stored = JSON.parse(await readFile(path, "utf8")) as { privateKey: JsonWebKey; publicKey: JsonWebKey };
    pair = {
      privateKey: await crypto.subtle.importKey("jwk", stored.privateKey, { name: "Ed25519" }, true, ["sign"]),
      publicKey: await crypto.subtle.importKey("jwk", stored.publicKey, { name: "Ed25519" }, true, ["verify"]),
    };
  } catch {
    pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    await mkdir(join(dataDir, "keys"), { recursive: true, mode: 0o700 });
    const exported = {
      privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
      publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
    };
    await writeFile(path, JSON.stringify(exported), { mode: 0o600 });
  }
  const publicKeyHex = toHex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    publicKeyHex,
    async sign(payload: unknown) {
      const sig = await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(canonicalJson(payload)));
      return toHex(sig);
    },
  };
}
