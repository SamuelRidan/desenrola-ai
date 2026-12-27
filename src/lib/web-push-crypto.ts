// Pure Web Crypto RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) utilities.
// Runs identically in Deno (Supabase Edge Runtime), modern browsers, and Node 19+.

export interface VapidKeyMaterial {
  publicKey: string; // 65-byte uncompressed P-256 point, base64url
  privateJwk: JsonWebKey;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(str: string): Uint8Array {
  const cleaned = (str || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + "=".repeat(padLen);
  if (typeof atob === "function") {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

export async function generateVapidKeys(cryptoApi: Crypto = globalThis.crypto): Promise<VapidKeyMaterial> {
  const kp = await cryptoApi.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const privateJwk = await cryptoApi.subtle.exportKey("jwk", kp.privateKey);
  const rawPub = new Uint8Array(await cryptoApi.subtle.exportKey("raw", kp.publicKey));
  return {
    publicKey: base64UrlEncode(rawPub),
    privateJwk,
  };
}

export function vapidFromRawEnvKeys(publicKeyB64Url: string, privateKeyB64Url: string): VapidKeyMaterial {
  const pubBytes = base64UrlDecode(publicKeyB64Url);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error("VAPID_PUBLIC_KEY inválida: esperado ponto P-256 não comprimido de 65 bytes.");
  }
  const privBytes = base64UrlDecode(privateKeyB64Url);
  if (privBytes.length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY inválida: esperado escalar privado P-256 de 32 bytes.");
  }
  const x = base64UrlEncode(pubBytes.slice(1, 33));
  const y = base64UrlEncode(pubBytes.slice(33, 65));
  const d = base64UrlEncode(privBytes);
  return {
    publicKey: base64UrlEncode(pubBytes),
    privateJwk: {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      d,
      ext: true,
    },
  };
}

export async function createVapidAuthHeader(
  params: {
    endpoint: string;
    subject: string;
    publicKey: string;
    privateJwk: JsonWebKey;
    expSeconds?: number;
  },
  cryptoApi: Crypto = globalThis.crypto
): Promise<{ authorization: string; jwt: string }> {
  const aud = new URL(params.endpoint).origin;
  const exp = params.expSeconds ?? Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify({ aud, exp, sub: params.subject })));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await cryptoApi.subtle.importKey(
    "jwk",
    params.privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await cryptoApi.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(signingInput))
  );
  const jwt = `${signingInput}.${base64UrlEncode(sig)}`;
  return {
    jwt,
    authorization: `vapid t=${jwt}, k=${params.publicKey}`,
  };
}

async function hkdfDerive(
  subtle: SubtleCrypto,
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  lengthBytes: number
): Promise<Uint8Array> {
  const baseKey = await subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: salt as BufferSource,
      info: info as BufferSource,
    },
    baseKey,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

/**
 * Encrypts a UTF-8 push payload per RFC 8291 (Message Encryption for Web Push) & RFC 8188 (aes128gcm).
 */
export async function encryptWebPushPayload(
  plaintext: string,
  subscriptionKeys: PushSubscriptionKeys,
  cryptoApi: Crypto = globalThis.crypto
): Promise<Uint8Array> {
  const uaPub = base64UrlDecode(subscriptionKeys.p256dh);
  const authSecret = base64UrlDecode(subscriptionKeys.auth);
  if (uaPub.length !== 65 || uaPub[0] !== 0x04) {
    throw new Error("Chave p256dh da inscrição inválida (esperado 65 bytes).");
  }
  if (authSecret.length < 16) {
    throw new Error("Segredo auth da inscrição inválido (esperado >= 16 bytes).");
  }

  const asKeyPair = await cryptoApi.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await cryptoApi.subtle.exportKey("raw", asKeyPair.publicKey));
  const uaKey = await cryptoApi.subtle.importKey("raw", uaPub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await cryptoApi.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeyPair.privateKey, 256)
  );

  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPub, asPub);
  const ikm = await hkdfDerive(cryptoApi.subtle, authSecret, ecdhSecret, keyInfo, 32);

  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const cek = await hkdfDerive(cryptoApi.subtle, salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfDerive(cryptoApi.subtle, salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const aesKey = await cryptoApi.subtle.importKey("raw", cek as BufferSource, { name: "AES-GCM" }, false, ["encrypt"]);
  const record = concatBytes(encoder.encode(plaintext), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await cryptoApi.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource, tagLength: 128 }, aesKey, record as BufferSource)
  );

  const rs = new Uint8Array([0x00, 0x00, 0x10, 0x00]); // 4096-byte record size
  const idLen = new Uint8Array([asPub.length]); // 65
  return concatBytes(salt, rs, idLen, asPub, ciphertext);
}

/**
 * Inverse RFC 8291 decryption (User-Agent side), used by automated tests to prove payload integrity.
 */
export async function decryptWebPushPayload(
  encryptedBody: Uint8Array,
  uaPrivateKey: CryptoKey,
  uaPublicBytes: Uint8Array,
  authSecret: Uint8Array,
  cryptoApi: Crypto = globalThis.crypto
): Promise<string> {
  const salt = encryptedBody.slice(0, 16);
  const idLen = encryptedBody[20];
  const asPub = encryptedBody.slice(21, 21 + idLen);
  const ciphertext = encryptedBody.slice(21 + idLen);

  const asKey = await cryptoApi.subtle.importKey("raw", asPub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await cryptoApi.subtle.deriveBits({ name: "ECDH", public: asKey }, uaPrivateKey, 256)
  );

  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublicBytes, asPub);
  const ikm = await hkdfDerive(cryptoApi.subtle, authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdfDerive(cryptoApi.subtle, salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfDerive(cryptoApi.subtle, salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const aesKey = await cryptoApi.subtle.importKey("raw", cek as BufferSource, { name: "AES-GCM" }, false, ["decrypt"]);
  const plainRecord = new Uint8Array(
    await cryptoApi.subtle.decrypt({ name: "AES-GCM", iv: nonce as BufferSource, tagLength: 128 }, aesKey, ciphertext as BufferSource)
  );

  let end = plainRecord.length - 1;
  while (end >= 0 && plainRecord[end] === 0x00) end--;
  if (end < 0 || plainRecord[end] !== 0x02) {
    throw new Error("Delimitador final RFC 8188 (0x02) ausente no payload decriptado.");
  }
  return decoder.decode(plainRecord.slice(0, end));
}
