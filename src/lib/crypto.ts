import type { DecryptedPayload } from "../types/chat";

function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface EphemeralIdentity {
  keyPair: CryptoKeyPair;
  publicJwk: JsonWebKey;
  fingerprint: string;
}

async function computeJwkThumbprint(jwk: JsonWebKey): Promise<string> {
  const canonical = `${jwk.crv ?? ""}:${jwk.x ?? ""}:${jwk.y ?? ""}`;
  const digest = await window.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join("");
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export async function generateEphemeralIdentity(): Promise<EphemeralIdentity> {
  const keyPair = await window.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"]
  );
  const publicJwk = await window.crypto.subtle.exportKey("jwk", keyPair.publicKey);
  const fingerprint = await computeJwkThumbprint(publicJwk);
  return { keyPair, publicJwk, fingerprint };
}

export async function deriveSessionSecurity(
  ownPrivateKey: CryptoKey,
  ownPublicJwk: JsonWebKey,
  peerPublicJwk: JsonWebKey,
  roomId: string
): Promise<{ aesKey: CryptoKey; safetyCode: string; peerFingerprint: string }> {
  const peerPublicKey = await window.crypto.subtle.importKey(
    "jwk",
    peerPublicJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  // Derive 256 shared ECDH bits
  const sharedBits = await window.crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPublicKey },
    ownPrivateKey,
    256
  );

  // Run HKDF with SHA-256 bound to the roomId so both peers obtain the exact AES-GCM-256 key
  const hkdfKey = await window.crypto.subtle.importKey(
    "raw",
    sharedBits,
    "HKDF",
    false,
    ["deriveKey"]
  );

  const enc = new TextEncoder();
  const aesKey = await window.crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(`twostranger:room:${roomId}`),
      info: enc.encode("twostranger-aes-256-gcm-v1"),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

  // Deterministic order-independent safety code so both strangers verify identical fingerprints
  const ownCoord = `${ownPublicJwk.x ?? ""}.${ownPublicJwk.y ?? ""}`;
  const peerCoord = `${peerPublicJwk.x ?? ""}.${peerPublicJwk.y ?? ""}`;
  const ordered = [ownCoord, peerCoord].sort().join("|");
  const safetyDigest = await window.crypto.subtle.digest(
    "SHA-256",
    enc.encode(`${roomId}|${ordered}`)
  );
  const hex = Array.from(new Uint8Array(safetyDigest))
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join("");
  const safetyCode = `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
  const peerFingerprint = await computeJwkThumbprint(peerPublicJwk);

  return { aesKey, safetyCode, peerFingerprint };
}

export async function encryptPayload(
  aesKey: CryptoKey,
  payload: DecryptedPayload
): Promise<{ iv: string; ciphertext: string }> {
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuffer = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    encoded
  );
  return {
    iv: arrayBufferToBase64(iv),
    ciphertext: arrayBufferToBase64(encryptedBuffer),
  };
}

export async function decryptPayload(
  aesKey: CryptoKey,
  ivBase64: string,
  ciphertextBase64: string
): Promise<DecryptedPayload> {
  const iv = base64ToUint8Array(ivBase64);
  const ciphertext = base64ToUint8Array(ciphertextBase64);
  const decryptedBuffer = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as Uint8Array<ArrayBuffer> },
    aesKey,
    ciphertext as Uint8Array<ArrayBuffer>
  );
  const jsonText = new TextDecoder().decode(decryptedBuffer);
  const parsed = JSON.parse(jsonText) as DecryptedPayload;
  if (
    !parsed ||
    (parsed.kind !== "text" && parsed.kind !== "svg") ||
    typeof parsed.body !== "string"
  ) {
    throw new Error("Malformed encrypted message payload");
  }
  return parsed;
}
