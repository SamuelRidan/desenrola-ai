import { describe, expect, it } from "vitest";
import {
  buildDueDateReminderTemplate,
  buildFillReminderTemplate,
  buildPersonalizedDueBodies,
  computeDueDaysDiff,
  detectDeviceLabel,
  urlBase64ToUint8Array,
} from "./push-notifications";
import {
  base64UrlDecode,
  base64UrlEncode,
  createVapidAuthHeader,
  decryptWebPushPayload,
  encryptWebPushPayload,
  generateVapidKeys,
  vapidFromRawEnvKeys,
} from "./web-push-crypto";

describe("push-notifications templates & helpers", () => {
  it("monta lembrete de preenchimento com contagem de pendências e destino /#/transacoes", () => {
    const tpl = buildFillReminderTemplate({
      monthLabel: "Dezembro 2026",
      cardName: "Nubank",
      unassignedCount: 8,
      noAliasCount: 5,
    });

    expect(tpl.title).toBe("📝 Preencher fatura de Dezembro 2026 (Nubank)");
    expect(tpl.targetUrl).toBe("/#/transacoes");
    expect(tpl.body.includes("8 lançamentos sem comprador")).toBe(true);
    expect(tpl.body.includes("5 sem apelido")).toBe(true);
  });

  it("calcula contagem regressiva da data de vencimento (faltam X dias, amanhã, hoje e vencida)", () => {
    expect(computeDueDaysDiff("2027-01-10", "2027-01-05")).toBe(5);
    expect(computeDueDaysDiff("2027-01-10", "2027-01-09")).toBe(1);
    expect(computeDueDaysDiff("2027-01-10", "2027-01-10")).toBe(0);
    expect(computeDueDaysDiff("2027-01-10", "2027-01-12")).toBe(-2);

    const in5 = buildDueDateReminderTemplate({
      monthLabel: "Dezembro 2026",
      cardName: "Itaú",
      dueDateIso: "2027-01-10",
      openBalance: 1250.5,
      todayIso: "2027-01-05",
    });
    expect(in5.title).toBe("📅 Vencimento em 10/01 (faltam 5 dias)");
    expect(in5.targetUrl).toBe("/#/pagamentos");
    expect(in5.body.includes("10/01/2027")).toBe(true);
    expect(in5.body.includes("1.250,50")).toBe(true);

    const today = buildDueDateReminderTemplate({
      monthLabel: "Dezembro 2026",
      dueDateIso: "2027-01-10",
      todayIso: "2027-01-10",
    });
    expect(today.title).toBe("🚨 Vence HOJE (10/01) — Fatura Dezembro 2026");

    const tomorrow = buildDueDateReminderTemplate({
      monthLabel: "Dezembro 2026",
      dueDateIso: "2027-01-10",
      todayIso: "2027-01-09",
    });
    expect(tomorrow.title).toBe("⏰ Vence AMANHÃ (10/01) — Fatura Dezembro 2026");
  });

  it("gera mensagens personalizadas de vencimento apenas para usuários com saldo em aberto", () => {
    const bodies = buildPersonalizedDueBodies({
      users: [
        { userId: "u-renata", name: "Renata Rodrigues", open: 450.75 },
        { userId: "u-samuel", name: "Samuel Ridan", open: 0 },
      ],
      monthLabel: "Dezembro 2026",
      cardName: "Nubank",
      dueDateIso: "2027-01-10",
      todayIso: "2027-01-08",
    });

    expect(Object.keys(bodies)).toEqual(["u-renata"]);
    expect(bodies["u-renata"].includes("Olá, Renata!")).toBe(true);
    expect(bodies["u-renata"].includes("450,75")).toBe(true);
  });

  it("converte base64url (chaves VAPID) sem perda de bytes e identifica rótulo do dispositivo", () => {
    const fakePub = new Uint8Array(65);
    fakePub[0] = 0x04;
    for (let i = 1; i < 65; i++) fakePub[i] = (i * 17) & 0xff;

    const fakePriv = new Uint8Array(32);
    for (let i = 0; i < 32; i++) fakePriv[i] = (i * 31 + 7) & 0xff;

    const pubB64 = base64UrlEncode(fakePub);
    const privB64 = base64UrlEncode(fakePriv);

    expect(urlBase64ToUint8Array(pubB64)).toEqual(fakePub);
    expect(base64UrlDecode(privB64)).toEqual(fakePriv);

    const vapid = vapidFromRawEnvKeys(pubB64, privB64);
    expect(vapid.publicKey).toBe(pubB64);
    expect(vapid.privateJwk.crv).toBe("P-256");

    expect(detectDeviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)")).toBe("iPhone (PWA)");
    expect(detectDeviceLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBe("Android");
  });

  it("criptografa e decripta payload RFC 8291 (aes128gcm) e assina VAPID ES256 quando WebCrypto disponível", async () => {
    if (!globalThis.crypto?.subtle) return;

    const vapid = await generateVapidKeys(globalThis.crypto);
    const auth = await createVapidAuthHeader(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        subject: "mailto:admin@desenrola.app",
        publicKey: vapid.publicKey,
        privateJwk: vapid.privateJwk,
      },
      globalThis.crypto
    );
    expect(auth.authorization.startsWith("vapid t=")).toBe(true);

    const uaKeyPair = await globalThis.crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]);
    const uaPubBytes = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", uaKeyPair.publicKey));
    const authSecret = globalThis.crypto.getRandomValues(new Uint8Array(16));

    const originalJson = JSON.stringify({
      title: "📝 Preencher fatura de Dezembro",
      body: "Toque para marcar suas compras!",
      url: "/#/transacoes",
    });

    const encrypted = await encryptWebPushPayload(
      originalJson,
      {
        p256dh: base64UrlEncode(uaPubBytes),
        auth: base64UrlEncode(authSecret),
      },
      globalThis.crypto
    );
    const decrypted = await decryptWebPushPayload(
      encrypted,
      uaKeyPair.privateKey,
      uaPubBytes,
      authSecret,
      globalThis.crypto
    );
    expect(decrypted).toBe(originalJson);
  });
});
