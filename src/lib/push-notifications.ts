import { supabase } from "@/integrations/supabase/client";
import { base64UrlDecode } from "@/lib/web-push-crypto";

export type NotificationKind = "fill_reminder" | "due_date" | "custom";

export interface AppNotificationRow {
  id: string;
  type: NotificationKind;
  title: string;
  body: string;
  target_url: string;
  due_date: string | null;
  statement_id: string | null;
  target_user_ids: string[] | null;
  sent_by: string | null;
  push_sent_count: number;
  push_failed_count: number;
  created_at: string;
}

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  device_label: string | null;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
}

export const PUSH_NOTIFICATIONS_SQL = `-- Execute no SQL Editor do Supabase para habilitar Push Notifications
CREATE TABLE IF NOT EXISTS public.push_vapid_config (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key TEXT NOT NULL,
  private_jwk JSONB NOT NULL,
  subject TEXT NOT NULL DEFAULT 'mailto:admin@desenrola.app',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.push_vapid_config ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.get_vapid_public_key()
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public_key FROM public.push_vapid_config WHERE id = 1 LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.get_vapid_public_key() TO authenticated;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions(user_id);
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users view own subscriptions and admins view all"
  ON public.push_subscriptions FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Users insert own subscriptions"
  ON public.push_subscriptions FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own subscriptions"
  ON public.push_subscriptions FOR UPDATE TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "Users delete own subscriptions and admins clean up"
  ON public.push_subscriptions FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER update_push_subscriptions_updated_at
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.app_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('fill_reminder', 'due_date', 'custom')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '/#/transacoes',
  due_date DATE,
  statement_id UUID REFERENCES public.statements(id) ON DELETE SET NULL,
  target_user_ids UUID[],
  sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  push_sent_count INT NOT NULL DEFAULT 0,
  push_failed_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_app_notifications_created_at ON public.app_notifications(created_at DESC);
ALTER TABLE public.app_notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users view notifications targeted to them or all, admins view all"
  ON public.app_notifications FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR target_user_ids IS NULL OR auth.uid() = ANY(target_user_ids));
CREATE POLICY "Admins insert notifications"
  ON public.app_notifications FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update notifications"
  ON public.app_notifications FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete notifications"
  ON public.app_notifications FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'app_notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.app_notifications;
    END IF;
  END IF;
END $$;`;

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function isMissingPushTableError(err: { code?: string; message?: string; status?: number } | null): boolean {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "PGRST205" || err.status === 404) return true;
  return /Could not find the table|relation .* does not exist|push_subscriptions|app_notifications/i.test(
    err.message || ""
  );
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  return base64UrlDecode(base64Url);
}

export function isWebPushSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  return "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}

export function detectDeviceLabel(userAgent?: string): string {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (/iPhone/i.test(ua)) return "iPhone (PWA)";
  if (/iPad/i.test(ua)) return "iPad (PWA)";
  if (/Android/i.test(ua)) return "Android";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "Dispositivo Web";
}

export function formatDateBR(isoDate: string): { short: string; full: string } {
  const parts = (isoDate || "").slice(0, 10).split("-");
  if (parts.length !== 3) return { short: isoDate, full: isoDate };
  const [y, m, d] = parts;
  return { short: `${d}/${m}`, full: `${d}/${m}/${y}` };
}

export function computeDueDaysDiff(dueDateIso: string, todayIso?: string): number {
  const baseToday = todayIso || new Date().toISOString().slice(0, 10);
  const dueMs = Date.parse(`${dueDateIso.slice(0, 10)}T00:00:00Z`);
  const todayMs = Date.parse(`${baseToday.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dueMs) || Number.isNaN(todayMs)) return 0;
  return Math.round((dueMs - todayMs) / 86_400_000);
}

export function buildFillReminderTemplate(params: {
  monthLabel: string;
  cardName?: string | null;
  unassignedCount?: number;
  noAliasCount?: number;
}): { title: string; body: string; targetUrl: string } {
  const cardPart = params.cardName && params.cardName !== "Todos os Cartões" ? ` (${params.cardName})` : "";
  const pendingParts: string[] = [];
  if ((params.unassignedCount ?? 0) > 0) {
    pendingParts.push(
      `${params.unassignedCount} lançamento${params.unassignedCount === 1 ? "" : "s"} sem comprador`
    );
  }
  if ((params.noAliasCount ?? 0) > 0) {
    pendingParts.push(`${params.noAliasCount} sem apelido`);
  }
  const detail = pendingParts.length > 0 ? ` — ainda há ${pendingParts.join(" e ")}` : "";

  return {
    title: `📝 Preencher fatura de ${params.monthLabel}${cardPart}`,
    body: `A fatura de ${params.monthLabel}${cardPart} está aguardando preenchimento no Desenrola AI${detail}. Toque para validar suas compras e colocar os apelidos!`,
    targetUrl: "/#/transacoes",
  };
}

export function buildDueDateReminderTemplate(params: {
  monthLabel: string;
  cardName?: string | null;
  dueDateIso: string;
  openBalance?: number;
  todayIso?: string;
}): { title: string; body: string; targetUrl: string; daysDiff: number } {
  const cardPart = params.cardName && params.cardName !== "Todos os Cartões" ? ` (${params.cardName})` : "";
  const { short, full } = formatDateBR(params.dueDateIso);
  const daysDiff = computeDueDaysDiff(params.dueDateIso, params.todayIso);

  let title: string;
  let whenPhrase: string;
  if (daysDiff < 0) {
    const late = Math.abs(daysDiff);
    title = `⚠️ Fatura vencida em ${short} — ${params.monthLabel}`;
    whenPhrase = `venceu há ${late} ${late === 1 ? "dia" : "dias"} (${full})`;
  } else if (daysDiff === 0) {
    title = `🚨 Vence HOJE (${short}) — Fatura ${params.monthLabel}`;
    whenPhrase = `vence HOJE (${full})`;
  } else if (daysDiff === 1) {
    title = `⏰ Vence AMANHÃ (${short}) — Fatura ${params.monthLabel}`;
    whenPhrase = `vence AMANHÃ (${full})`;
  } else {
    title = `📅 Vencimento em ${short} (faltam ${daysDiff} dias)`;
    whenPhrase = `vence em ${full} (faltam ${daysDiff} dias)`;
  }

  const balancePart =
    typeof params.openBalance === "number" && params.openBalance > 0.01
      ? ` Saldo total em aberto: R$ ${formatBRL(params.openBalance)}.`
      : "";

  return {
    title,
    body: `Lembrete: a fatura de ${params.monthLabel}${cardPart} ${whenPhrase}.${balancePart} Confira sua parte e registre o pagamento no app!`,
    targetUrl: "/#/pagamentos",
    daysDiff,
  };
}

export function buildPersonalizedDueBodies(params: {
  users: { userId: string; name: string; open: number }[];
  monthLabel: string;
  cardName?: string | null;
  dueDateIso: string;
  todayIso?: string;
}): Record<string, string> {
  const cardPart = params.cardName && params.cardName !== "Todos os Cartões" ? ` (${params.cardName})` : "";
  const { full } = formatDateBR(params.dueDateIso);
  const daysDiff = computeDueDaysDiff(params.dueDateIso, params.todayIso);
  const whenText =
    daysDiff < 0
      ? `venceu em ${full}`
      : daysDiff === 0
        ? `vence HOJE (${full})`
        : daysDiff === 1
          ? `vence AMANHÃ (${full})`
          : `vence em ${full}`;

  const map: Record<string, string> = {};
  for (const u of params.users) {
    if (u.open <= 0.01) continue;
    const firstName = (u.name || "Olá").split(" ")[0];
    map[u.userId] =
      `Olá, ${firstName}! A fatura de ${params.monthLabel}${cardPart} ${whenText}. Sua parte em aberto é R$ ${formatBRL(u.open)}. Toque para ver detalhes e registrar o pagamento.`;
  }
  return map;
}

export async function fetchVapidPublicKey(): Promise<string> {
  const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim();
  if (envKey) return envKey;

  const { data: rpcKey } = await supabase.rpc("get_vapid_public_key");
  if (rpcKey && typeof rpcKey === "string") return rpcKey;

  const { data, error } = await supabase.functions.invoke("push-notifications", {
    body: { action: "get-public-key" },
  });
  if (error) {
    throw new Error(
      "Não foi possível obter a chave pública de Push. Verifique se a Edge Function 'push-notifications' e a migração SQL foram publicadas no Supabase."
    );
  }
  if (data?.error) throw new Error(data.error);
  if (!data?.publicKey) throw new Error("Chave VAPID pública não retornada pelo servidor.");
  return data.publicKey as string;
}

export async function getCurrentDevicePushStatus(): Promise<{
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
  endpoint: string | null;
}> {
  if (!isWebPushSupported()) {
    return { supported: false, permission: "unsupported", subscribed: false, endpoint: null };
  }
  const permission = Notification.permission;
  if (permission !== "granted") {
    return { supported: true, permission, subscribed: false, endpoint: null };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return { supported: true, permission, subscribed: false, endpoint: null };
    const sub = await reg.pushManager.getSubscription();
    return {
      supported: true,
      permission,
      subscribed: Boolean(sub),
      endpoint: sub?.endpoint ?? null,
    };
  } catch {
    return { supported: true, permission, subscribed: false, endpoint: null };
  }
}

export async function subscribeCurrentDeviceToPush(userId: string): Promise<{ endpoint: string }> {
  if (!isWebPushSupported()) {
    throw new Error("Este navegador não suporta Web Push Notifications.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Permissão de notificações bloqueada nas configurações do navegador/celular."
        : "Permissão de notificações não concedida."
    );
  }

  const baseUrl = import.meta.env.BASE_URL || "/";
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    reg = await navigator.serviceWorker.register(`${baseUrl}sw.js`, { scope: baseUrl });
  }
  await navigator.serviceWorker.ready;

  const publicKey = await fetchVapidPublicKey();
  const appServerKey = urlBase64ToUint8Array(publicKey);

  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    const existingKey = sub.options?.applicationServerKey
      ? new Uint8Array(sub.options.applicationServerKey)
      : null;
    const sameKey =
      existingKey &&
      existingKey.length === appServerKey.length &&
      existingKey.every((b, idx) => b === appServerKey[idx]);
    if (!sameKey) {
      await sub.unsubscribe().catch(() => undefined);
      sub = null;
    }
  }

  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey as BufferSource,
    });
  }

  const json = sub.toJSON();
  const endpoint = json.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;

  if (!endpoint || !p256dh || !auth) {
    throw new Error("O navegador gerou uma inscrição Push incompleta.");
  }

  const { error } = await supabase.from("push_subscriptions").upsert(
    {
      user_id: userId,
      endpoint,
      p256dh,
      auth,
      device_label: detectDeviceLabel(),
      user_agent: navigator.userAgent.slice(0, 250),
    },
    { onConflict: "endpoint" }
  );

  if (error) {
    if (isMissingPushTableError(error)) {
      throw new Error("A tabela 'push_subscriptions' ainda não existe no Supabase. Execute a migração SQL.");
    }
    throw new Error(error.message);
  }

  return { endpoint };
}

export async function unsubscribeCurrentDeviceFromPush(userId: string): Promise<void> {
  if (!isWebPushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  const endpoint = sub?.endpoint;
  if (sub) {
    await sub.unsubscribe().catch(() => undefined);
  }
  if (endpoint) {
    await supabase.from("push_subscriptions").delete().eq("user_id", userId).eq("endpoint", endpoint);
  }
}

export async function sendSelfTestPush(): Promise<{ sent: number; failed: number; localFallback?: boolean }> {
  const { data, error } = await supabase.functions.invoke("push-notifications", {
    body: { action: "test-self" },
  });

  if (!error && !data?.error) {
    return { sent: Number(data?.sent || 0), failed: Number(data?.failed || 0) };
  }

  // Fallback local notification via Service Worker if Edge Function isn't deployed yet
  if (isWebPushSupported() && Notification.permission === "granted") {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.showNotification("🔔 Teste Local — Desenrola AI", {
        body: "Notificação local funcionando! Publique a Edge Function 'push-notifications' para receber também com o app fechado.",
        icon: "./pwa-192x192.png",
        badge: "./pwa-192x192.png",
      });
      return { sent: 1, failed: 0, localFallback: true };
    }
  }

  throw new Error(data?.error || error?.message || "Falha ao enviar notificação de teste.");
}

export async function dispatchAdminPushNotification(payload: {
  type: NotificationKind;
  title: string;
  body: string;
  targetUrl: string;
  dueDate?: string | null;
  statementId?: string | null;
  targetUserIds?: string[] | null;
  perUserBodies?: Record<string, string>;
  sentByUserId?: string;
}): Promise<{
  notificationId?: string;
  sent: number;
  failed: number;
  totalDevices: number;
  notifiedUserCount: number;
  edgeFunctionMissing?: boolean;
}> {
  const { data, error } = await supabase.functions.invoke("push-notifications", {
    body: {
      action: "send",
      type: payload.type,
      title: payload.title,
      body: payload.body,
      targetUrl: payload.targetUrl,
      dueDate: payload.dueDate || null,
      statementId: payload.statementId || null,
      targetUserIds: payload.targetUserIds && payload.targetUserIds.length > 0 ? payload.targetUserIds : null,
      perUserBodies: payload.perUserBodies || {},
    },
  });

  if (!error && !data?.error) {
    return {
      notificationId: data.notificationId,
      sent: Number(data.sent || 0),
      failed: Number(data.failed || 0),
      totalDevices: Number(data.totalDevices || 0),
      notifiedUserCount: Number(data.notifiedUserCount || 0),
    };
  }

  // Fallback: if Edge Function isn't deployed yet, still save to app_notifications so Realtime/in-app works
  const errMsg = data?.error || error?.message || "";
  const isEdgeMissing = /Failed to send a request|FunctionsHttpError|404|RelayError|not found/i.test(errMsg);

  if (isEdgeMissing) {
    const { data: inserted, error: dbErr } = await supabase
      .from("app_notifications")
      .insert({
        type: payload.type,
        title: payload.title,
        body: payload.body,
        target_url: payload.targetUrl,
        due_date: payload.dueDate || null,
        statement_id: payload.statementId || null,
        target_user_ids: payload.targetUserIds && payload.targetUserIds.length > 0 ? payload.targetUserIds : null,
        sent_by: payload.sentByUserId || null,
      })
      .select("id")
      .single();

    if (dbErr) {
      if (isMissingPushTableError(dbErr)) {
        throw new Error("As tabelas de Push ainda não existem no Supabase. Copie e execute o SQL de migração abaixo.");
      }
      throw new Error(dbErr.message);
    }

    return {
      notificationId: inserted?.id,
      sent: 0,
      failed: 0,
      totalDevices: 0,
      notifiedUserCount: 0,
      edgeFunctionMissing: true,
    };
  }

  throw new Error(errMsg || "Falha ao disparar notificação.");
}
