import { createClient } from "https://esm.sh/@supabase/supabase-js@2.100.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const encoder = new TextEncoder();

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const cleaned = (str || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function generateVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const privateJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { publicKey: base64UrlEncode(rawPub), privateJwk };
}

function vapidFromRawEnvKeys(publicKeyB64Url: string, privateKeyB64Url: string) {
  const pubBytes = base64UrlDecode(publicKeyB64Url);
  const privBytes = base64UrlDecode(privateKeyB64Url);
  const x = base64UrlEncode(pubBytes.slice(1, 33));
  const y = base64UrlEncode(pubBytes.slice(33, 65));
  const d = base64UrlEncode(privBytes);
  return {
    publicKey: base64UrlEncode(pubBytes),
    privateJwk: { kty: "EC", crv: "P-256", x, y, d, ext: true } as JsonWebKey,
  };
}

async function getOrCreateVapidConfig(adminClient: ReturnType<typeof createClient>) {
  const envPub = Deno.env.get("VAPID_PUBLIC_KEY");
  const envPriv = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@desenrola.app";

  if (envPub && envPriv) {
    return { ...vapidFromRawEnvKeys(envPub, envPriv), subject };
  }

  const { data: existing } = await adminClient
    .from("push_vapid_config")
    .select("public_key, private_jwk, subject")
    .eq("id", 1)
    .maybeSingle();

  if (existing?.public_key && existing?.private_jwk) {
    return {
      publicKey: existing.public_key as string,
      privateJwk: existing.private_jwk as JsonWebKey,
      subject: (existing.subject as string) || subject,
    };
  }

  const generated = await generateVapidKeys();
  const { error: insertErr } = await adminClient.from("push_vapid_config").upsert({
    id: 1,
    public_key: generated.publicKey,
    private_jwk: generated.privateJwk,
    subject,
  });

  if (insertErr) {
    throw new Error(
      `Falha ao salvar chaves VAPID automáticas (${insertErr.message}). Execute a migração SQL de push notifications.`
    );
  }

  return { ...generated, subject };
}

async function createVapidAuthorization(
  endpoint: string,
  subject: string,
  publicKey: string,
  privateJwk: JsonWebKey
): Promise<string> {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify({ aud, exp, sub: subject })));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(signingInput))
  );
  return `vapid t=${signingInput}.${base64UrlEncode(sig)}, k=${publicKey}`;
}

async function hkdfDerive(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, lengthBytes: number) {
  const baseKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    baseKey,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

async function encryptWebPushPayload(plaintext: string, p256dh: string, auth: string): Promise<Uint8Array> {
  const uaPub = base64UrlDecode(p256dh);
  const authSecret = base64UrlDecode(auth);

  const asKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeyPair.privateKey, 256)
  );

  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPub, asPub);
  const ikm = await hkdfDerive(authSecret, ecdhSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfDerive(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfDerive(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const record = concatBytes(encoder.encode(plaintext), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, record)
  );

  const rs = new Uint8Array([0x00, 0x00, 0x10, 0x00]);
  const idLen = new Uint8Array([asPub.length]);
  return concatBytes(salt, rs, idLen, asPub, ciphertext);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Não autorizado (cabeçalho Authorization ausente)." });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");

    if (!supabaseUrl || !serviceRoleKey || !anonKey) {
      return jsonResponse({ error: "Configuração de ambiente do Supabase incompleta na Edge Function." });
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user: caller },
    } = await userClient.auth.getUser();

    if (!caller) {
      return jsonResponse({ error: "Sessão expirada ou usuário não autenticado." });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body = await req.json().catch(() => ({}));
    const action = body?.action || "get-public-key";

    // ── 1. Return public VAPID key (auto-creates pair on first request) ──
    if (action === "get-public-key") {
      const vapid = await getOrCreateVapidConfig(adminClient);
      return jsonResponse({ publicKey: vapid.publicKey });
    }

    // ── 2. Self-test push on the caller's own subscribed devices ──
    if (action === "test-self") {
      const vapid = await getOrCreateVapidConfig(adminClient);
      const { data: subs, error: subsErr } = await adminClient
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth")
        .eq("user_id", caller.id);

      if (subsErr) return jsonResponse({ error: subsErr.message });
      if (!subs || subs.length === 0) {
        return jsonResponse({ error: "Nenhum aparelho inscrito para o seu usuário ainda." });
      }

      const payloadStr = JSON.stringify({
        title: "🔔 Teste do Desenrola AI",
        body: "Tudo certo! Este aparelho está pronto para receber lembretes de preenchimento e vencimento.",
        url: "/#/transacoes",
        type: "custom",
        tag: `desenrola-test-${Date.now()}`,
      });

      let sent = 0;
      let failed = 0;
      const staleIds: string[] = [];

      await Promise.all(
        subs.map(async (sub) => {
          try {
            const encrypted = await encryptWebPushPayload(payloadStr, sub.p256dh, sub.auth);
            const authorization = await createVapidAuthorization(
              sub.endpoint,
              vapid.subject,
              vapid.publicKey,
              vapid.privateJwk
            );
            const res = await fetch(sub.endpoint, {
              method: "POST",
              headers: {
                Authorization: authorization,
                "Content-Type": "application/octet-stream",
                "Content-Encoding": "aes128gcm",
                "Content-Length": String(encrypted.byteLength),
                TTL: "86400",
                Urgency: "high",
              },
              body: encrypted,
            });
            if (res.status >= 200 && res.status < 300) {
              sent += 1;
            } else {
              failed += 1;
              if (res.status === 404 || res.status === 410) staleIds.push(sub.id);
            }
          } catch {
            failed += 1;
          }
        })
      );

      if (staleIds.length > 0) {
        await adminClient.from("push_subscriptions").delete().in("id", staleIds);
      }

      return jsonResponse({ sent, failed });
    }

    // ── 3. Admin Dispatch ("send") ──
    if (action === "send") {
      const { data: roleData } = await adminClient
        .from("user_roles")
        .select("role")
        .eq("user_id", caller.id)
        .eq("role", "admin")
        .maybeSingle();

      if (!roleData) {
        return jsonResponse({ error: "Acesso negado: apenas administradores podem disparar notificações." });
      }

      const type = ["fill_reminder", "due_date", "custom"].includes(body.type) ? body.type : "custom";
      const title = String(body.title || "").trim();
      const messageBody = String(body.body || "").trim();
      const targetUrl = String(body.targetUrl || "/#/transacoes").trim();
      const dueDate = body.dueDate || null;
      const statementId = body.statementId || null;
      const targetUserIds: string[] | null =
        Array.isArray(body.targetUserIds) && body.targetUserIds.length > 0 ? body.targetUserIds : null;
      const perUserBodies: Record<string, string> =
        body.perUserBodies && typeof body.perUserBodies === "object" ? body.perUserBodies : {};

      if (!title || !messageBody) {
        return jsonResponse({ error: "Título e mensagem são obrigatórios." });
      }

      // Log notification in app_notifications (triggers Realtime + history)
      const { data: insertedLog, error: logErr } = await adminClient
        .from("app_notifications")
        .insert({
          type,
          title,
          body: messageBody,
          target_url: targetUrl,
          due_date: dueDate,
          statement_id: statementId,
          target_user_ids: targetUserIds,
          sent_by: caller.id,
        })
        .select("id")
        .single();

      if (logErr) {
        return jsonResponse({ error: `Erro ao registrar notificação: ${logErr.message}` });
      }

      const vapid = await getOrCreateVapidConfig(adminClient);

      let subsQuery = adminClient
        .from("push_subscriptions")
        .select("id, user_id, endpoint, p256dh, auth");
      if (targetUserIds) {
        subsQuery = subsQuery.in("user_id", targetUserIds);
      }
      const { data: subs, error: subsErr } = await subsQuery;
      if (subsErr) {
        return jsonResponse({ error: `Erro ao buscar aparelhos inscritos: ${subsErr.message}` });
      }

      let sent = 0;
      let failed = 0;
      const staleIds: string[] = [];
      const notifiedUsers = new Set<string>();

      await Promise.all(
        (subs || []).map(async (sub) => {
          const customBody = perUserBodies[sub.user_id] || messageBody;
          const payloadStr = JSON.stringify({
            notificationId: insertedLog?.id,
            title,
            body: customBody,
            url: targetUrl,
            type,
            tag: `desenrola-${type}-${insertedLog?.id || Date.now()}`,
          });

          try {
            const encrypted = await encryptWebPushPayload(payloadStr, sub.p256dh, sub.auth);
            const authorization = await createVapidAuthorization(
              sub.endpoint,
              vapid.subject,
              vapid.publicKey,
              vapid.privateJwk
            );
            const res = await fetch(sub.endpoint, {
              method: "POST",
              headers: {
                Authorization: authorization,
                "Content-Type": "application/octet-stream",
                "Content-Encoding": "aes128gcm",
                "Content-Length": String(encrypted.byteLength),
                TTL: "86400",
                Urgency: "high",
              },
              body: encrypted,
            });
            if (res.status >= 200 && res.status < 300) {
              sent += 1;
              notifiedUsers.add(sub.user_id);
            } else {
              failed += 1;
              if (res.status === 404 || res.status === 410) staleIds.push(sub.id);
            }
          } catch {
            failed += 1;
          }
        })
      );

      if (staleIds.length > 0) {
        await adminClient.from("push_subscriptions").delete().in("id", staleIds);
      }

      if (insertedLog?.id) {
        await adminClient
          .from("app_notifications")
          .update({ push_sent_count: sent, push_failed_count: failed })
          .eq("id", insertedLog.id);
      }

      return jsonResponse({
        notificationId: insertedLog?.id,
        sent,
        failed,
        totalDevices: (subs || []).length,
        notifiedUserCount: notifiedUsers.size,
      });
    }

    return jsonResponse({ error: `Ação desconhecida: ${action}` }, 400);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: msg });
  }
});
