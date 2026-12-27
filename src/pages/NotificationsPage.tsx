import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useProfiles, USER_COLORS } from "@/hooks/useProfiles";
import UserAvatar from "@/components/UserAvatar";
import {
  buildDueDateReminderTemplate,
  buildFillReminderTemplate,
  buildPersonalizedDueBodies,
  computeDueDaysDiff,
  dispatchAdminPushNotification,
  formatDateBR,
  getCurrentDevicePushStatus,
  isMissingPushTableError,
  PUSH_NOTIFICATIONS_SQL,
  sendSelfTestPush,
  subscribeCurrentDeviceToPush,
  type AppNotificationRow,
  type NotificationKind,
  type PushSubscriptionRow,
} from "@/lib/push-notifications";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bell,
  BellRing,
  CalendarClock,
  CheckCircle,
  ClipboardList,
  Copy,
  Megaphone,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";

const MONTHS = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

const CARD_DUE_DAY_STORAGE_KEY = "desenrola_card_due_days_v1";

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function readSavedDueDays(): Record<string, number> {
  try {
    const raw = localStorage.getItem(CARD_DUE_DAY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveCardDueDay(cardKey: string, dueDateIso: string) {
  const day = parseInt((dueDateIso || "").split("-")[2] || "", 10);
  if (!cardKey || Number.isNaN(day) || day < 1 || day > 31) return;
  try {
    const cur = readSavedDueDays();
    cur[cardKey] = day;
    localStorage.setItem(CARD_DUE_DAY_STORAGE_KEY, JSON.stringify(cur));
  } catch {
    // ignore storage errors
  }
}

function suggestDefaultDueDate(stmtMonth?: number, stmtYear?: number, cardId?: string): string {
  const savedDays = readSavedDueDays();
  const preferredDay = (cardId && savedDays[cardId]) || savedDays.default || 10;
  const now = new Date();
  let year = stmtYear || now.getFullYear();
  let month = stmtMonth || now.getMonth() + 1;

  // If the chosen day in statement month has already passed relative to statement month, keep sensible date
  const candidate = new Date(Date.UTC(year, month - 1, Math.min(preferredDay, 28)));
  if (candidate.getTime() < Date.now() - 20 * 86_400_000) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  const maxDay = new Date(year, month, 0).getDate();
  const clampedDay = Math.min(preferredDay, maxDay);
  return `${year}-${String(month).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

type StatementOption = {
  id: string;
  card_id: string;
  month: number;
  year: number;
  total_fatura: number;
  previous_balance: number;
  credit_cards: { name: string } | null;
};

export default function NotificationsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const { profiles, profileMap, avatarMap, userColorMap } = useProfiles();

  const initialKind = ((): NotificationKind => {
    const q = searchParams.get("tipo");
    if (q === "due_date" || q === "fill_reminder" || q === "custom") return q;
    return "fill_reminder";
  })();

  const [kind, setKind] = useState<NotificationKind>(initialKind);
  const [selectedStatementId, setSelectedStatementId] = useState<string>(searchParams.get("fatura") || "");
  const [dueDate, setDueDate] = useState<string>(() => suggestDefaultDueDate());
  const [personalizeAmounts, setPersonalizeAmounts] = useState<boolean>(true);

  const [targetMode, setTargetMode] = useState<"all" | "selected">("all");
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());

  const [title, setTitle] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [targetUrl, setTargetUrl] = useState<string>(
    initialKind === "due_date" ? "/#/pagamentos" : "/#/transacoes"
  );
  const [isEditedManually, setIsEditedManually] = useState<boolean>(false);

  const [sending, setSending] = useState<boolean>(false);
  const [edgeDeployHint, setEdgeDeployHint] = useState<boolean>(false);
  const [myDeviceSubscribed, setMyDeviceSubscribed] = useState<boolean>(false);
  const [enablingSelf, setEnablingSelf] = useState<boolean>(false);

  useEffect(() => {
    getCurrentDevicePushStatus().then((st) => setMyDeviceSubscribed(st.subscribed));
  }, []);

  // ── 1. Fetch Completed Statements ──
  const { data: statements = [] } = useQuery({
    queryKey: ["push-statements"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("statements")
        .select("id, card_id, month, year, total_fatura, previous_balance, credit_cards(name)")
        .eq("status", "completed")
        .order("year", { ascending: false })
        .order("month", { ascending: false });
      if (error) return [] as StatementOption[];
      return (data ?? []) as unknown as StatementOption[];
    },
  });

  useEffect(() => {
    if (statements.length > 0 && !selectedStatementId) {
      setSelectedStatementId(statements[0].id);
    }
  }, [statements, selectedStatementId]);

  const activeStatement = useMemo(
    () => statements.find((s) => s.id === selectedStatementId) || statements[0] || null,
    [statements, selectedStatementId]
  );

  // Update suggested due date when statement changes
  useEffect(() => {
    if (activeStatement) {
      setDueDate(suggestDefaultDueDate(activeStatement.month, activeStatement.year, activeStatement.card_id));
    }
  }, [activeStatement]);

  // ── 2. Fetch Transactions + Payments for Active Statement (for live pending counts & open balances) ──
  const { data: statementData } = useQuery({
    queryKey: ["push-statement-stats", activeStatement?.id],
    enabled: Boolean(activeStatement?.id),
    queryFn: async () => {
      if (!activeStatement) return null;
      const [txRes, payRes] = await Promise.all([
        supabase
          .from("transactions")
          .select("id, amount, type, alias, transaction_assignments(user_id, share_amount)")
          .eq("statement_id", activeStatement.id)
          .limit(5000),
        supabase
          .from("invoice_payments")
          .select("amount_paid, paid_by_user_id")
          .eq("statement_id", activeStatement.id),
      ]);
      return {
        transactions: txRes.data ?? [],
        payments: payRes.data ?? [],
      };
    },
  });

  const statementMetrics = useMemo(() => {
    if (!activeStatement) {
      return {
        monthLabel: "Mês Atual",
        cardName: null as string | null,
        unassignedCount: 0,
        noAliasCount: 0,
        openBalance: 0,
        userBalances: [] as { userId: string; name: string; assigned: number; paid: number; open: number }[],
      };
    }

    const monthLabel = `${MONTHS[activeStatement.month - 1]} ${activeStatement.year}`;
    const cardName = activeStatement.credit_cards?.name || "Cartão";
    const txs = statementData?.transactions ?? [];
    const pays = statementData?.payments ?? [];

    let unassignedCount = 0;
    let noAliasCount = 0;
    let purchasesPos = 0;
    let purchasesNeg = 0;
    let interest = 0;
    const assignedByUser: Record<string, number> = {};

    for (const t of txs as any[]) {
      const amt = Number(t.amount) || 0;
      const type = t.type || "purchase";
      if (type === "payment") continue;
      if (type === "interest") interest += amt;
      else if (amt < 0) purchasesNeg += Math.abs(amt);
      else purchasesPos += amt;

      const assigns = t.transaction_assignments || [];
      if (amt > 0) {
        if (assigns.length === 0) unassignedCount += 1;
        if (!t.alias) noAliasCount += 1;
      }
      for (const a of assigns) {
        assignedByUser[a.user_id] = (assignedByUser[a.user_id] || 0) + (Number(a.share_amount) || 0);
      }
    }

    const totalCharges = Math.round((purchasesPos - purchasesNeg + interest) * 100) / 100;
    const invoiceTotal =
      Number(activeStatement.total_fatura) > 0
        ? Number(activeStatement.total_fatura)
        : Math.round(((Number(activeStatement.previous_balance) || 0) + totalCharges) * 100) / 100;

    let totalPaid = 0;
    const paidByUser: Record<string, number> = {};
    for (const p of pays as any[]) {
      const v = Number(p.amount_paid) || 0;
      totalPaid += v;
      if (p.paid_by_user_id) {
        paidByUser[p.paid_by_user_id] = (paidByUser[p.paid_by_user_id] || 0) + v;
      }
    }

    const openBalance = Math.max(0, Math.round((invoiceTotal - totalPaid) * 100) / 100);
    const uids = new Set([...Object.keys(assignedByUser), ...Object.keys(paidByUser)]);
    const userBalances = Array.from(uids)
      .map((uid) => {
        const assigned = Math.round((assignedByUser[uid] || 0) * 100) / 100;
        const paid = Math.round((paidByUser[uid] || 0) * 100) / 100;
        const open = Math.max(0, Math.round((assigned - paid) * 100) / 100);
        return {
          userId: uid,
          name: profileMap[uid] || "Usuário",
          assigned,
          paid,
          open,
        };
      })
      .sort((a, b) => b.open - a.open);

    return { monthLabel, cardName, unassignedCount, noAliasCount, openBalance, userBalances };
  }, [activeStatement, statementData, profileMap]);

  // ── 3. Fetch Subscribed Devices & Notification History ──
  const { data: pushOverview, refetch: refetchOverview } = useQuery({
    queryKey: ["admin-push-overview"],
    queryFn: async () => {
      const [subsRes, histRes] = await Promise.all([
        supabase
          .from("push_subscriptions")
          .select("id, user_id, endpoint, device_label, user_agent, created_at, updated_at")
          .order("updated_at", { ascending: false }),
        supabase
          .from("app_notifications")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(20),
      ]);

      const tableMissing = isMissingPushTableError(subsRes.error) || isMissingPushTableError(histRes.error);
      return {
        tableMissing,
        subscriptions: (subsRes.data ?? []) as PushSubscriptionRow[],
        history: (histRes.data ?? []) as AppNotificationRow[],
      };
    },
  });

  const subsByUser = useMemo(() => {
    const map: Record<string, PushSubscriptionRow[]> = {};
    for (const s of pushOverview?.subscriptions ?? []) {
      if (!map[s.user_id]) map[s.user_id] = [];
      map[s.user_id].push(s);
    }
    return map;
  }, [pushOverview?.subscriptions]);

  // ── Auto-generate template whenever mode/fatura/dueDate changes (unless user typed custom text) ──
  const applyTemplate = useCallback(
    (targetKind: NotificationKind) => {
      if (targetKind === "fill_reminder") {
        const tpl = buildFillReminderTemplate({
          monthLabel: statementMetrics.monthLabel,
          cardName: statementMetrics.cardName,
          unassignedCount: statementMetrics.unassignedCount,
          noAliasCount: statementMetrics.noAliasCount,
        });
        setTitle(tpl.title);
        setBody(tpl.body);
        setTargetUrl(tpl.targetUrl);
      } else if (targetKind === "due_date") {
        const tpl = buildDueDateReminderTemplate({
          monthLabel: statementMetrics.monthLabel,
          cardName: statementMetrics.cardName,
          dueDateIso: dueDate,
          openBalance: statementMetrics.openBalance,
        });
        setTitle(tpl.title);
        setBody(tpl.body);
        setTargetUrl(tpl.targetUrl);
      } else {
        setTitle("📣 Aviso — Desenrola AI");
        setBody("");
        setTargetUrl("/#/transacoes");
      }
      setIsEditedManually(false);
    },
    [statementMetrics, dueDate]
  );

  useEffect(() => {
    if (!isEditedManually && kind !== "custom") {
      applyTemplate(kind);
    }
  }, [kind, applyTemplate, isEditedManually]);

  const handleSelectKind = (nextKind: NotificationKind) => {
    setKind(nextKind);
    setIsEditedManually(false);
    applyTemplate(nextKind);
  };

  const personalizedPreview = useMemo(() => {
    if (kind !== "due_date" || !personalizeAmounts) return {};
    return buildPersonalizedDueBodies({
      users: statementMetrics.userBalances,
      monthLabel: statementMetrics.monthLabel,
      cardName: statementMetrics.cardName,
      dueDateIso: dueDate,
    });
  }, [kind, personalizeAmounts, statementMetrics, dueDate]);

  const toggleUserTarget = (uid: string) => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const selectUsersWithOpenBalance = () => {
    const ids = statementMetrics.userBalances.filter((u) => u.open > 0.01).map((u) => u.userId);
    if (ids.length === 0) {
      toast.info("Nenhuma pessoa com saldo em aberto nesta fatura.");
      return;
    }
    setTargetMode("selected");
    setSelectedUserIds(new Set(ids));
  };

  const handleEnableMyDevice = async () => {
    if (!user?.id) return;
    setEnablingSelf(true);
    try {
      await subscribeCurrentDeviceToPush(user.id);
      setMyDeviceSubscribed(true);
      await refetchOverview();
      toast.success("Push ativado neste aparelho!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setEnablingSelf(false);
    }
  };

  const handleTestMyDevice = async () => {
    setEnablingSelf(true);
    try {
      const res = await sendSelfTestPush();
      if (res.localFallback) {
        setEdgeDeployHint(true);
        toast.success("Notificação local exibida! Publique a Edge Function para push com o app fechado.");
      } else {
        toast.success("Push de teste enviado para o seu aparelho!");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setEnablingSelf(false);
    }
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      toast.error("Preencha o título e a mensagem da notificação.");
      return;
    }
    if (targetMode === "selected" && selectedUserIds.size === 0) {
      toast.error("Selecione pelo menos uma pessoa ou mude para 'Todos os usuários'.");
      return;
    }

    if (kind === "due_date" && activeStatement) {
      saveCardDueDay(activeStatement.card_id || "default", dueDate);
    }

    setSending(true);
    try {
      const targetIds = targetMode === "selected" ? Array.from(selectedUserIds) : null;
      const res = await dispatchAdminPushNotification({
        type: kind,
        title: title.trim(),
        body: body.trim(),
        targetUrl,
        dueDate: kind === "due_date" ? dueDate : null,
        statementId: activeStatement?.id || null,
        targetUserIds: targetIds,
        perUserBodies: kind === "due_date" && personalizeAmounts ? personalizedPreview : {},
        sentByUserId: user?.id,
      });

      if (res.edgeFunctionMissing) {
        setEdgeDeployHint(true);
        toast.success("Aviso registrado e enviado em tempo real no app!", {
          description: "Para entregar push com o celular bloqueado/fechado, publique a Edge Function 'push-notifications'.",
        });
      } else {
        toast.success(
          `Notificação disparada! (${res.sent} aparelho${res.sent === 1 ? "" : "s"} via Push + alerta no app)`
        );
      }

      await queryClient.invalidateQueries({ queryKey: ["admin-push-overview"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    const { error } = await supabase.from("app_notifications").delete().eq("id", id);
    if (error) toast.error(error.message);
    else {
      toast.success("Registro removido do histórico.");
      void refetchOverview();
    }
  };

  const copyMigrationSql = async () => {
    try {
      await navigator.clipboard.writeText(PUSH_NOTIFICATIONS_SQL);
      toast.success("SQL da migração copiado! Cole no SQL Editor do Supabase e clique em Run.");
    } catch {
      toast.error("Não foi possível copiar automaticamente.");
    }
  };

  const dueDaysDiff = useMemo(() => computeDueDaysDiff(dueDate), [dueDate]);
  const totalSubscribedDevices = pushOverview?.subscriptions.length ?? 0;
  const totalSubscribedUsers = Object.keys(subsByUser).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-heading font-bold flex items-center gap-2">
            <BellRing className="w-6 h-6 text-primary" />
            Notificações Push (PWA)
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Dispare lembretes de preenchimento de compras e alertas da data de vencimento da fatura
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!myDeviceSubscribed ? (
            <Button size="sm" variant="outline" disabled={enablingSelf} onClick={handleEnableMyDevice}>
              <Smartphone className="w-4 h-4 mr-1.5 text-primary" />
              {enablingSelf ? "Ativando..." : "Ativar Push neste aparelho"}
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={enablingSelf} onClick={handleTestMyDevice}>
              <Sparkles className="w-4 h-4 mr-1.5 text-primary" />
              {enablingSelf ? "Enviando..." : "Testar no meu aparelho"}
            </Button>
          )}
        </div>
      </div>

      {/* SQL Migration Setup Banner (shown only if tables aren't created yet) */}
      {pushOverview?.tableMissing && (
        <Card className="border-amber-500/40 bg-amber-500/10">
          <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                  1º passo: Criar tabelas de Push no Supabase
                </p>
                <p className="text-xs text-amber-800/90 dark:text-amber-300">
                  Copie o SQL da migração e execute uma única vez no <strong>SQL Editor</strong> do Supabase, além de
                  publicar a função <code>npx supabase functions deploy push-notifications</code>.
                </p>
              </div>
            </div>
            <Button size="sm" onClick={copyMigrationSql} className="shrink-0">
              <Copy className="w-4 h-4 mr-1.5" />
              Copiar SQL da Migração
            </Button>
          </CardContent>
        </Card>
      )}

      {edgeDeployHint && (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-3.5 flex items-start gap-2.5 text-xs">
            <Bell className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-foreground">
                Para entregar Push com o aplicativo fechado (em segundo plano):
              </p>
              <p className="text-muted-foreground mt-0.5">
                Publique a Edge Function no Supabase com:{" "}
                <code className="px-1.5 py-0.5 rounded bg-muted font-mono text-[11px]">
                  npx supabase functions deploy push-notifications
                </code>
                . As chaves VAPID são geradas e salvas automaticamente no primeiro envio!
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="shadow-card">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Aparelhos com Push Ativo</p>
              <p className="text-xl font-heading font-bold">{totalSubscribedDevices}</p>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-card">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-600">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Usuários Conectados ao Push</p>
              <p className="text-xl font-heading font-bold">
                {totalSubscribedUsers} <span className="text-xs font-normal text-muted-foreground">de {profiles.length}</span>
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-card">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-600">
              <Send className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Últimos Disparos Registrados</p>
              <p className="text-xl font-heading font-bold">{pushOverview?.history.length ?? 0}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Grid: Composer + Subscribed Users */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Left 2 Columns: Notification Composer */}
        <Card className="lg:col-span-2 shadow-card">
          <CardHeader className="pb-3 border-b border-border/60">
            <CardTitle className="font-heading text-base md:text-lg">Montar e Disparar Notificação</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleDispatch} className="space-y-5">
              {/* 1. Template Mode Selector */}
              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                  1. Qual tipo de lembrete deseja enviar?
                </Label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleSelectKind("fill_reminder")}
                    className={`p-3 rounded-xl border-2 text-left transition-all ${
                      kind === "fill_reminder"
                        ? "border-primary bg-primary/10 shadow-sm"
                        : "border-border bg-card hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <ClipboardList className={`w-4 h-4 ${kind === "fill_reminder" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className="font-semibold text-sm">Preenchimento</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Lembrar de marcar quem comprou e apelidos
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectKind("due_date")}
                    className={`p-3 rounded-xl border-2 text-left transition-all ${
                      kind === "due_date"
                        ? "border-amber-500 bg-amber-500/10 shadow-sm"
                        : "border-border bg-card hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <CalendarClock className={`w-4 h-4 ${kind === "due_date" ? "text-amber-600" : "text-muted-foreground"}`} />
                      <span className="font-semibold text-sm">Vencimento</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Avisar data de vencimento e valor em aberto
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectKind("custom")}
                    className={`p-3 rounded-xl border-2 text-left transition-all ${
                      kind === "custom"
                        ? "border-primary bg-primary/10 shadow-sm"
                        : "border-border bg-card hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Megaphone className={`w-4 h-4 ${kind === "custom" ? "text-primary" : "text-muted-foreground"}`} />
                      <span className="font-semibold text-sm">Aviso Livre</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Escrever comunicado personalizado
                    </p>
                  </button>
                </div>
              </div>

              {/* 2. Fatura & Due Date Context */}
              {kind !== "custom" && statements.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-muted/30 border border-border/70">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Fatura de referência</Label>
                    <Select
                      value={selectedStatementId}
                      onValueChange={(v) => {
                        setSelectedStatementId(v);
                        setIsEditedManually(false);
                      }}
                    >
                      <SelectTrigger className="h-10 bg-background">
                        <SelectValue placeholder="Selecione a fatura" />
                      </SelectTrigger>
                      <SelectContent>
                        {statements.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {MONTHS[s.month - 1]} {s.year} · {s.credit_cards?.name || "Cartão"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {kind === "fill_reminder" && (
                      <p className="text-[11px] text-muted-foreground pt-0.5">
                        Detectado:{" "}
                        <strong className="text-foreground">{statementMetrics.unassignedCount}</strong> sem comprador ·{" "}
                        <strong className="text-foreground">{statementMetrics.noAliasCount}</strong> sem apelido
                      </p>
                    )}
                    {kind === "due_date" && (
                      <p className="text-[11px] text-muted-foreground pt-0.5">
                        Saldo aberto na fatura:{" "}
                        <strong className="text-foreground">R$ {formatBRL(statementMetrics.openBalance)}</strong>
                      </p>
                    )}
                  </div>

                  {kind === "due_date" && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label className="text-xs">Data de Vencimento da Fatura *</Label>
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${
                            dueDaysDiff <= 0
                              ? "border-destructive/40 text-destructive bg-destructive/10"
                              : dueDaysDiff <= 3
                                ? "border-amber-500/40 text-amber-700 bg-amber-500/10"
                                : "border-primary/30 text-primary bg-primary/5"
                          }`}
                        >
                          {dueDaysDiff < 0
                            ? `Venceu há ${Math.abs(dueDaysDiff)}d`
                            : dueDaysDiff === 0
                              ? "Vence HOJE"
                              : dueDaysDiff === 1
                                ? "Vence AMANHÃ"
                                : `Faltam ${dueDaysDiff} dias`}
                        </Badge>
                      </div>
                      <Input
                        type="date"
                        value={dueDate}
                        onChange={(e) => {
                          setDueDate(e.target.value);
                          setIsEditedManually(false);
                        }}
                        className="h-10 bg-background"
                        required
                      />
                      <label className="flex items-center gap-2 pt-1 cursor-pointer text-xs text-foreground">
                        <Checkbox
                          checked={personalizeAmounts}
                          onCheckedChange={(v) => setPersonalizeAmounts(Boolean(v))}
                        />
                        <span>Enviar o valor individual em aberto de cada pessoa</span>
                      </label>
                    </div>
                  )}
                </div>
              )}

              {/* 3. Title, Message & Target Screen */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                    2. Conteúdo da Notificação
                  </Label>
                  {kind !== "custom" && isEditedManually && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs text-primary"
                      onClick={() => applyTemplate(kind)}
                    >
                      <RotateCcw className="w-3 h-3 mr-1" />
                      Restaurar texto sugerido
                    </Button>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Título *</Label>
                  <Input
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setIsEditedManually(true);
                    }}
                    placeholder="Ex: 📝 Preencher fatura de Dezembro"
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">
                    Mensagem {kind === "due_date" && personalizeAmounts ? "(padrão / histórico)" : "*"}
                  </Label>
                  <Textarea
                    rows={3}
                    value={body}
                    onChange={(e) => {
                      setBody(e.target.value);
                      setIsEditedManually(true);
                    }}
                    placeholder="Digite o texto que aparecerá na tela de bloqueio do celular..."
                    required
                  />
                </div>

                {kind === "due_date" && personalizeAmounts && Object.keys(personalizedPreview).length > 0 && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-1.5">
                    <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      Prévia personalizada por pessoa (enviada no Push de cada aparelho):
                    </p>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {Object.entries(personalizedPreview).map(([uid, text]) => (
                        <p key={uid} className="text-[11px] text-muted-foreground">
                          <strong className="text-foreground">{profileMap[uid] || "Usuário"}:</strong> {text}
                        </p>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label className="text-xs">Tela aberta ao tocar na notificação</Label>
                  <Select value={targetUrl} onValueChange={setTargetUrl}>
                    <SelectTrigger className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="/#/transacoes">Tela de Transações (preencher compras e apelidos)</SelectItem>
                      <SelectItem value="/#/pagamentos">Tela de Pagamentos (ver saldo e registrar pagamento)</SelectItem>
                      <SelectItem value="/#/divisao">Divisão de Despesas</SelectItem>
                      <SelectItem value="/#/painel">Painel Geral</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* 4. Recipients Selection */}
              <div className="space-y-2.5 pt-2 border-t border-border/60">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                    3. Quem deve receber?
                  </Label>
                  {kind === "due_date" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={selectUsersWithOpenBalance}
                    >
                      Selecionar apenas quem falta pagar
                    </Button>
                  )}
                </div>

                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={targetMode === "all" ? "default" : "outline"}
                    onClick={() => setTargetMode("all")}
                  >
                    Todos os usuários ({profiles.length})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={targetMode === "selected" ? "default" : "outline"}
                    onClick={() => setTargetMode("selected")}
                  >
                    Escolher pessoas ({selectedUserIds.size})
                  </Button>
                </div>

                {targetMode === "selected" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    {profiles.map((p, idx) => {
                      const checked = selectedUserIds.has(p.user_id);
                      const colors = userColorMap[p.user_id] || USER_COLORS[idx % USER_COLORS.length];
                      const userSubs = subsByUser[p.user_id] || [];
                      const bal = statementMetrics.userBalances.find((u) => u.userId === p.user_id);
                      return (
                        <label
                          key={p.user_id}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                            checked ? "border-primary bg-primary/5" : "border-border hover:bg-muted/30"
                          }`}
                        >
                          <Checkbox checked={checked} onCheckedChange={() => toggleUserTarget(p.user_id)} />
                          <UserAvatar
                            name={p.full_name}
                            avatarUrl={avatarMap[p.user_id]}
                            colorScheme={colors}
                            size="sm"
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-semibold truncate">{p.full_name}</p>
                            <p className="text-[10px] text-muted-foreground">
                              {userSubs.length > 0
                                ? `🔔 ${userSubs.length} aparelho${userSubs.length > 1 ? "s" : ""}`
                                : "Sem push (verá no app)"}
                              {bal && bal.open > 0.01 ? ` · Aberto R$ ${formatBRL(bal.open)}` : ""}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <Button type="submit" className="w-full h-11 text-sm font-semibold" disabled={sending}>
                <Send className="w-4 h-4 mr-2" />
                {sending
                  ? "Disparando Notificação Push..."
                  : targetMode === "all"
                    ? "Disparar Push para Todos Agora"
                    : `Disparar Push para ${selectedUserIds.size} Pessoa${selectedUserIds.size === 1 ? "" : "s"}`}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Right Column: Connected Devices per User */}
        <Card className="shadow-card">
          <CardHeader className="pb-3 border-b border-border/60">
            <CardTitle className="font-heading text-base flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-primary" />
              Status de Push por Pessoa
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              Quem já clicou no sininho e ativou as notificações no celular ou computador
            </p>
          </CardHeader>
          <CardContent className="pt-4 space-y-2.5">
            {profiles.map((p, idx) => {
              const colors = userColorMap[p.user_id] || USER_COLORS[idx % USER_COLORS.length];
              const subs = subsByUser[p.user_id] || [];
              const devices = Array.from(new Set(subs.map((s) => s.device_label || "Aparelho")));
              return (
                <div
                  key={p.user_id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-border/70 bg-card"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <UserAvatar
                      name={p.full_name}
                      avatarUrl={avatarMap[p.user_id]}
                      colorScheme={colors}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{p.full_name}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {subs.length > 0 ? devices.join(", ") : "Ainda não ativou no aparelho"}
                      </p>
                    </div>
                  </div>
                  {subs.length > 0 ? (
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-emerald-500/10 text-emerald-700 border-emerald-500/25 shrink-0"
                    >
                      <CheckCircle className="w-3 h-3 mr-1" />
                      {subs.length} ativo{subs.length > 1 ? "s" : ""}
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] text-muted-foreground shrink-0">
                      Pendente
                    </Badge>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {/* History Table */}
      <Card className="shadow-card">
        <CardHeader className="pb-3 border-b border-border/60">
          <CardTitle className="font-heading text-base md:text-lg">Histórico de Notificações Disparadas</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {pushOverview?.history && pushOverview.history.length > 0 ? (
            <div className="divide-y divide-border/60">
              {pushOverview.history.map((n) => (
                <div key={n.id} className="p-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className={
                          n.type === "due_date"
                            ? "text-[10px] border-amber-500/30 bg-amber-500/10 text-amber-700"
                            : n.type === "fill_reminder"
                              ? "text-[10px] border-primary/30 bg-primary/10 text-primary"
                              : "text-[10px]"
                        }
                      >
                        {n.type === "due_date"
                          ? `Vencimento${n.due_date ? ` (${formatDateBR(n.due_date).short})` : ""}`
                          : n.type === "fill_reminder"
                            ? "Preenchimento"
                            : "Aviso"}
                      </Badge>
                      <span className="font-semibold text-sm">{n.title}</span>
                      <span className="text-xs text-muted-foreground">
                        · {new Date(n.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{n.body}</p>
                    <p className="text-[11px] text-muted-foreground">
                      Destinatários:{" "}
                      <strong>
                        {!n.target_user_ids || n.target_user_ids.length === 0
                          ? "Todos"
                          : n.target_user_ids.map((id) => (profileMap[id] || "Usuário").split(" ")[0]).join(", ")}
                      </strong>{" "}
                      · Push entregues: <strong>{n.push_sent_count}</strong>
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      title="Remover do histórico"
                      onClick={() => handleDeleteHistory(n.id)}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">
              Nenhum disparo realizado ainda. Escolha um modelo acima e envie o primeiro lembrete!
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
