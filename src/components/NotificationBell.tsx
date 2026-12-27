import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { usePwaInstall } from "@/hooks/usePwaInstall";
import {
  getCurrentDevicePushStatus,
  isMissingPushTableError,
  isWebPushSupported,
  sendSelfTestPush,
  subscribeCurrentDeviceToPush,
  unsubscribeCurrentDeviceFromPush,
  type AppNotificationRow,
} from "@/lib/push-notifications";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Bell, BellOff, BellRing, CalendarClock, ClipboardList, Download, ExternalLink, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const SEEN_STORAGE_KEY = "desenrola_seen_notifications_v1";

function readSeenIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenIds(ids: Set<string>) {
  try {
    localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(Array.from(ids).slice(-200)));
  } catch {
    // ignore quota errors
  }
}

export function hashUrlToRoute(targetUrl: string): string {
  const cleaned = (targetUrl || "/#/transacoes").trim();
  const hashIdx = cleaned.indexOf("#");
  if (hashIdx >= 0) {
    const route = cleaned.slice(hashIdx + 1);
    return route.startsWith("/") ? route : `/${route}`;
  }
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

// ── Shared singleton state across header + sidebar NotificationBell instances ──
// Prevents duplicate Supabase Realtime channels (which throw if `.on()` is called on an
// already-subscribed channel topic) and keeps unread badges & push status synchronized.
type PushDeviceState = {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
};

type SharedState = {
  userId: string | null;
  notifications: AppNotificationRow[];
  seenIds: Set<string>;
  pushState: PushDeviceState;
};

let sharedState: SharedState = {
  userId: null,
  notifications: [],
  seenIds: readSeenIds(),
  pushState: { supported: false, permission: "unsupported", subscribed: false },
};

const listeners = new Set<() => void>();
let activeRealtimeUserId: string | null = null;
let activeChannel: ReturnType<typeof supabase.channel> | null = null;
let subscriberMountCount = 0;
let channelSeq = 0;
let latestNavigate: ((route: string) => void) | null = null;

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

function setSharedPartial(patch: Partial<SharedState>) {
  sharedState = { ...sharedState, ...patch };
  notifyListeners();
}

async function refreshSharedPushStatus() {
  const st = await getCurrentDevicePushStatus();
  setSharedPartial({
    pushState: { supported: st.supported, permission: st.permission, subscribed: st.subscribed },
  });
}

async function loadSharedNotifications(userId: string) {
  try {
    const { data, error } = await supabase
      .from("app_notifications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(15);
    if (error) {
      if (!isMissingPushTableError(error)) {
        console.warn("[Notifications]", error.message);
      }
      return;
    }
    const filtered = ((data || []) as AppNotificationRow[]).filter(
      (n) => !n.target_user_ids || n.target_user_ids.length === 0 || n.target_user_ids.includes(userId)
    );
    setSharedPartial({ userId, notifications: filtered });
  } catch {
    // ignore offline / test environment errors
  }
}

function ensureRealtimeChannel(userId: string) {
  if (typeof supabase.channel !== "function") return;
  if (activeChannel && activeRealtimeUserId === userId) return;

  if (activeChannel) {
    const prev = activeChannel;
    activeChannel = null;
    activeRealtimeUserId = null;
    void supabase.removeChannel(prev);
  }

  // Unique channel topic per creation avoids collision on StrictMode / HMR / multi-instance mounts
  channelSeq += 1;
  const topic = `app-notifications-${userId}-${channelSeq}`;
  activeRealtimeUserId = userId;

  try {
    const channel = supabase
      .channel(topic)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "app_notifications" },
        (payload) => {
          const row = payload.new as AppNotificationRow;
          if (!row?.id) return;
          if (row.target_user_ids && row.target_user_ids.length > 0 && !row.target_user_ids.includes(userId)) {
            return;
          }

          const exists = sharedState.notifications.some((n) => n.id === row.id);
          if (!exists) {
            setSharedPartial({
              notifications: [row, ...sharedState.notifications].slice(0, 15),
            });
          }

          if (row.sent_by !== userId) {
            const route = hashUrlToRoute(row.target_url);
            toast.info(row.title, {
              description: row.body,
              duration: 9000,
              action: {
                label: "Abrir",
                onClick: () => latestNavigate?.(route),
              },
            });

            if (
              row.push_sent_count === 0 &&
              isWebPushSupported() &&
              Notification.permission === "granted" &&
              typeof document !== "undefined" &&
              document.visibilityState === "hidden"
            ) {
              navigator.serviceWorker
                .getRegistration()
                .then((reg) =>
                  reg?.showNotification(row.title, {
                    body: row.body,
                    icon: "./pwa-192x192.png",
                    badge: "./pwa-192x192.png",
                    data: { url: row.target_url, notificationId: row.id, type: row.type },
                  })
                )
                .catch(() => undefined);
            }
          }
        }
      );

    activeChannel = channel;
    channel.subscribe();
  } catch (err) {
    console.warn("[Notifications Realtime]", err);
    activeChannel = null;
    activeRealtimeUserId = null;
  }
}

function teardownRealtimeIfUnused() {
  if (subscriberMountCount > 0) return;
  if (activeChannel) {
    const ch = activeChannel;
    activeChannel = null;
    activeRealtimeUserId = null;
    if (typeof supabase.removeChannel === "function") {
      void supabase.removeChannel(ch);
    }
  }
}

export default function NotificationBell({ variant = "header" }: { variant?: "header" | "sidebar" }) {
  const { user, role } = useAuth();
  const navigate = useNavigate();
  const { isIos, isInstalled, openInstallPrompt } = usePwaInstall();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [, forceRender] = useState(0);

  latestNavigate = navigate;
  const isIosNeedsInstall = isIos && !isInstalled;

  useEffect(() => {
    const onChange = () => forceRender((v) => v + 1);
    listeners.add(onChange);
    subscriberMountCount += 1;

    void refreshSharedPushStatus();

    return () => {
      listeners.delete(onChange);
      subscriberMountCount = Math.max(0, subscriberMountCount - 1);
      teardownRealtimeIfUnused();
    };
  }, []);

  useEffect(() => {
    if (!user?.id) {
      if (sharedState.userId !== null) {
        setSharedPartial({ userId: null, notifications: [] });
      }
      return;
    }

    if (sharedState.userId !== user.id) {
      setSharedPartial({ userId: user.id, notifications: [], seenIds: readSeenIds() });
      void loadSharedNotifications(user.id);
    }
    ensureRealtimeChannel(user.id);
  }, [user?.id]);

  // Listen for Service Worker postMessage navigation when user taps OS notification (only on header instance to avoid double navigation)
  useEffect(() => {
    if (variant !== "header") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const handler = (event: MessageEvent) => {
      if (event.data?.type === "PUSH_NAVIGATE" && event.data?.url) {
        navigate(hashUrlToRoute(String(event.data.url)));
      }
    };
    navigator.serviceWorker.addEventListener("message", handler);
    return () => navigator.serviceWorker.removeEventListener("message", handler);
  }, [navigate, variant]);

  const { notifications, seenIds, pushState } = sharedState;

  const unreadCount = useMemo(
    () => notifications.filter((n) => !seenIds.has(n.id)).length,
    [notifications, seenIds]
  );

  const markAllSeen = useCallback(() => {
    if (sharedState.notifications.length === 0) return;
    const next = new Set(sharedState.seenIds);
    sharedState.notifications.forEach((n) => next.add(n.id));
    writeSeenIds(next);
    setSharedPartial({ seenIds: next });
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      void refreshSharedPushStatus();
      if (user?.id) void loadSharedNotifications(user.id);
      markAllSeen();
    }
  };

  const handleEnablePush = async () => {
    if (!user?.id) return;
    setBusy(true);
    try {
      await subscribeCurrentDeviceToPush(user.id);
      await refreshSharedPushStatus();
      toast.success("Notificações Push ativadas neste aparelho!");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleDisablePush = async () => {
    if (!user?.id) return;
    setBusy(true);
    try {
      await unsubscribeCurrentDeviceFromPush(user.id);
      await refreshSharedPushStatus();
      toast.info("Notificações Push desativadas neste aparelho.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleSelfTest = async () => {
    setTesting(true);
    try {
      const res = await sendSelfTestPush();
      if (res.localFallback) {
        toast.success("Notificação local exibida! (Publique a Edge Function para envio em segundo plano).");
      } else if (res.sent > 0) {
        toast.success("Push de teste enviado! Confira a barra de notificações do seu aparelho.");
      } else {
        toast.warning("Nenhum aparelho recebeu o push de teste. Tente desativar e ativar novamente.");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      {variant === "sidebar" ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => handleOpenChange(true)}
          className="w-full justify-start mb-1 text-sidebar-foreground hover:bg-sidebar-accent relative"
        >
          {pushState.subscribed ? (
            <BellRing className="w-4 h-4 mr-2 text-emerald-400" />
          ) : (
            <Bell className="w-4 h-4 mr-2" />
          )}
          <span className="truncate">Notificações</span>
          {unreadCount > 0 ? (
            <span className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-[11px] font-bold">
              {unreadCount}
            </span>
          ) : !pushState.subscribed ? (
            <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">
              Ativar
            </span>
          ) : (
            <span className="ml-auto w-2 h-2 rounded-full bg-emerald-400" title="Push ativo neste aparelho" />
          )}
        </Button>
      ) : (
        <button
          type="button"
          onClick={() => handleOpenChange(true)}
          aria-label="Notificações"
          title="Notificações e alertas Push"
          className="relative inline-flex items-center justify-center w-11 h-11 rounded-xl bg-sidebar-accent text-white border border-sidebar-border active:scale-95 transition-transform touch-manipulation"
        >
          {pushState.subscribed ? (
            <BellRing className="w-5 h-5 text-emerald-400" />
          ) : (
            <Bell className="w-5 h-5" />
          )}
          {unreadCount > 0 ? (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-destructive text-white text-[10px] font-bold flex items-center justify-center shadow">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          ) : !pushState.subscribed ? (
            <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-amber-400" />
          ) : null}
        </button>
      )}

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-md max-h-[88dvh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="font-heading flex items-center gap-2">
              <BellRing className="w-5 h-5 text-primary" />
              Notificações do Aplicativo
            </DialogTitle>
            <DialogDescription>
              Receba avisos de preenchimento de compras e lembretes de vencimento da fatura direto no celular.
            </DialogDescription>
          </DialogHeader>

          {/* Push Subscription Card */}
          <div
            className={cn(
              "rounded-xl border p-3.5 space-y-2.5",
              pushState.subscribed
                ? "bg-emerald-500/5 border-emerald-500/25"
                : "bg-primary/5 border-primary/20"
            )}
          >
            {isIosNeedsInstall ? (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-foreground">
                  📱 No iPhone, instale o PWA primeiro para ativar Push
                </p>
                <p className="text-xs text-muted-foreground">
                  O iOS exige que o app esteja adicionado à <strong>Tela de Início</strong> para liberar notificações
                  push em segundo plano.
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setOpen(false);
                    openInstallPrompt();
                  }}
                >
                  <Download className="w-4 h-4 mr-1.5" />
                  Ver como instalar no iPhone
                </Button>
              </div>
            ) : !pushState.supported ? (
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                <BellOff className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>
                  Este navegador não suporta Web Push em segundo plano. Você ainda verá os avisos aqui dentro do app.
                </span>
              </div>
            ) : pushState.subscribed ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      Push ativo neste aparelho
                    </span>
                  </div>
                  <Badge variant="outline" className="text-[10px] border-emerald-500/30 text-emerald-700">
                    Conectado
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="flex-1 h-8 text-xs"
                    disabled={testing}
                    onClick={handleSelfTest}
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-1.5 text-primary" />
                    {testing ? "Enviando..." : "Testar neste aparelho"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    onClick={handleDisablePush}
                  >
                    Desativar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-xs text-foreground font-medium">
                  Ative as notificações push para ser avisado mesmo quando o aplicativo estiver fechado.
                </p>
                {pushState.permission === "denied" && (
                  <p className="text-[11px] text-destructive">
                    As notificações estão bloqueadas nas configurações do navegador/sistema. Libere a permissão para
                    este site/app e tente novamente.
                  </p>
                )}
                <Button type="button" size="sm" className="w-full" disabled={busy} onClick={handleEnablePush}>
                  <BellRing className="w-4 h-4 mr-1.5" />
                  {busy ? "Ativando..." : "Ativar Notificações Push"}
                </Button>
              </div>
            )}
          </div>

          {/* Admin Shortcut to Dispatch Panel */}
          {role === "admin" && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full justify-between font-semibold"
              onClick={() => {
                setOpen(false);
                navigate("/notificacoes");
              }}
            >
              <span className="flex items-center gap-2">
                <Send className="w-4 h-4 text-primary" />
                Disparar lembrete para usuários (Admin)
              </span>
              <ExternalLink className="w-3.5 h-3.5 text-muted-foreground" />
            </Button>
          )}

          {/* Recent Notifications Feed */}
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
              Últimos avisos recebidos
            </p>
            {notifications.length === 0 ? (
              <div className="py-8 text-center text-muted-foreground text-xs border border-dashed rounded-xl">
                Nenhuma notificação enviada até o momento.
              </div>
            ) : (
              notifications.map((n) => {
                const isDue = n.type === "due_date";
                const isFill = n.type === "fill_reminder";
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate(hashUrlToRoute(n.target_url));
                    }}
                    className="w-full text-left rounded-xl border border-border bg-card hover:bg-muted/40 p-3 transition-colors space-y-1"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isDue ? (
                          <CalendarClock className="w-4 h-4 text-amber-600 shrink-0" />
                        ) : isFill ? (
                          <ClipboardList className="w-4 h-4 text-primary shrink-0" />
                        ) : (
                          <Bell className="w-4 h-4 text-primary shrink-0" />
                        )}
                        <p className="text-xs font-semibold text-foreground truncate">{n.title}</p>
                      </div>
                      <span className="text-[10px] text-muted-foreground whitespace-nowrap shrink-0">
                        {new Date(n.created_at).toLocaleDateString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3">{n.body}</p>
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
