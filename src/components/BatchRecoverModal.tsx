import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import {
  History, Loader2, CheckCircle, AlertCircle, Users, Tag, Layers,
  CalendarClock, Store, UserCircle, ArrowRight, Check, X, Clock,
  ShieldCheck, Copy, UserCheck,
} from "lucide-react";
import {
  buildBatchSuggestions,
  type BatchSuggestion,
  type HistoryTransactionInput,
  type StatementTransactionRow,
  type SuggestionSource,
  type ValidationDecision,
} from "@/lib/batch-recover";
import {
  fetchValidationsForTransactions,
  saveUserValidations,
  TRANSACTION_VALIDATIONS_SQL,
  type ValidationStatus,
} from "@/lib/transaction-validations";
import UserAvatar from "@/components/UserAvatar";

const MONTH_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const LOOKBACK_MONTHS = 6;

const USER_COLORS = [
  { bg: "bg-violet-500/15", text: "text-violet-600", border: "border-violet-500/25" },
  { bg: "bg-sky-500/15", text: "text-sky-600", border: "border-sky-500/25" },
  { bg: "bg-amber-500/15", text: "text-amber-600", border: "border-amber-500/25" },
  { bg: "bg-rose-500/15", text: "text-rose-600", border: "border-rose-500/25" },
  { bg: "bg-emerald-500/15", text: "text-emerald-600", border: "border-emerald-500/25" },
  { bg: "bg-indigo-500/15", text: "text-indigo-600", border: "border-indigo-500/25" },
];

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function getInitials(name: string) {
  return name.split(" ").map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
}

const SOURCE_CONFIG: Record<SuggestionSource, { label: string; icon: typeof CalendarClock; cls: string }> = {
  installment: { label: "Parcela anterior", icon: CalendarClock, cls: "bg-emerald-500/10 text-emerald-700 border-emerald-500/25" },
  merchant: { label: "Mesmo estabelecimento", icon: Store, cls: "bg-sky-500/10 text-sky-700 border-sky-500/25" },
  holder: { label: "Responsável do cartão", icon: UserCircle, cls: "bg-amber-500/10 text-amber-700 border-amber-500/25" },
};

interface StatementLookupRow {
  id: string;
  month: number;
  year: number;
  credit_cards: { name: string } | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  statementId: string | null;
  transactions: StatementTransactionRow[];
  profileMap: Record<string, string>;
  avatarMap?: Record<string, string | null>;
  currentUserId?: string;
  userRole?: string | null;
  onAssignTransaction?: (tx: { id: string; amount: number; description: string }) => void;
}

async function fetchHistory(statementIds: string[]): Promise<StatementTransactionRow[]> {
  const all: StatementTransactionRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("transactions")
      .select("id, description, alias, amount, type, card_holder, statement_id, transaction_assignments(user_id, share_amount)")
      .in("statement_id", statementIds)
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as StatementTransactionRow[];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

const INVALIDATE_KEYS = [
  "transactions",
  "transaction-validations",
  "assignments",
  "my-assignments",
  "monthly-expenses",
  "expense-split",
  "statement-txs-payments",
  "user-cockpit-data",
  "payoff-assignments",
];

export default function BatchRecoverModal({
  open,
  onOpenChange,
  statementId,
  transactions,
  profileMap,
  avatarMap = {},
  currentUserId = "",
  userRole = "user",
  onAssignTransaction,
}: Props) {
  const queryClient = useQueryClient();
  const isAdmin = userRole === "admin";

  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [suggestions, setSuggestions] = useState<BatchSuggestion[]>([]);
  const [notFound, setNotFound] = useState<BatchSuggestion[]>([]);
  const [tableMissing, setTableMissing] = useState(false);

  // Admin state: checkbox selection + filters (by user & by validation status)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [userFilter, setUserFilter] = useState<string>("all");
  const [adminStatusFilter, setAdminStatusFilter] = useState<"all" | "pending" | "confirmed" | "rejected">("all");

  // Regular user state: per-tx decision ("confirmed" | "rejected" | "pending") & filter
  const [initialDecisions, setInitialDecisions] = useState<Record<string, ValidationDecision>>({});
  const [draftDecisions, setDraftDecisions] = useState<Record<string, ValidationDecision>>({});
  const [userStatusFilter, setUserStatusFilter] = useState<"all" | "pending" | "confirmed" | "rejected">("pending");
  const [showNotFound, setShowNotFound] = useState(false);

  const userColorMap = useMemo(() => {
    const map: Record<string, (typeof USER_COLORS)[0]> = {};
    Object.keys(profileMap).forEach((uid, i) => {
      map[uid] = USER_COLORS[i % USER_COLORS.length];
    });
    return map;
  }, [profileMap]);

  useEffect(() => {
    if (!open || !statementId) {
      setSuggestions([]);
      setNotFound([]);
      setSelected(new Set());
      setUserFilter("all");
      setAdminStatusFilter("all");
      setUserStatusFilter("pending");
      setInitialDecisions({});
      setDraftDecisions({});
      setShowNotFound(false);
      setTableMissing(false);
      return;
    }

    let cancelled = false;

    const analyze = async () => {
      setLoading(true);
      try {
        // 1. Janela de faturas: atual + últimos N meses
        const { data: stmtsData, error: stmtErr } = await supabase
          .from("statements")
          .select("id, month, year, credit_cards(name)");
        if (stmtErr) throw stmtErr;

        const stmts = (stmtsData ?? []) as unknown as StatementLookupRow[];
        const current = stmts.find((s) => s.id === statementId);
        if (!current) throw new Error("Fatura atual não encontrada");
        const curOrd = current.year * 12 + current.month;

        const stmtDistance: Record<string, number> = {};
        const stmtLabels: Record<string, string> = {};
        for (const s of stmts) {
          const d = curOrd - (s.year * 12 + s.month);
          if (d >= 0 && d <= LOOKBACK_MONTHS) {
            if (d === 0 && s.id !== statementId) continue;
            stmtDistance[s.id] = d;
            stmtLabels[s.id] = `${MONTH_SHORT[s.month - 1]}/${s.year} · ${s.credit_cards?.name || "Cartão"}`;
          }
        }

        const actionableIds = transactions
          .filter((t) => (t.type || "purchase") !== "payment" && Number(t.amount) > 0)
          .map((t) => t.id);

        // 2. Buscar histórico + validações existentes em paralelo
        const [rawHistory, validationsRes] = await Promise.all([
          fetchHistory(Object.keys(stmtDistance)),
          fetchValidationsForTransactions(actionableIds),
        ]);

        if (cancelled) return;

        const historyInputs: HistoryTransactionInput[] = rawHistory.map((t) => ({
          ...t,
          distance: stmtDistance[t.statement_id] ?? LOOKBACK_MONTHS,
        }));

        const { suggestions: built, notFound: missing } = buildBatchSuggestions({
          currentTransactions: transactions,
          historyTransactions: historyInputs,
          statementLabels: stmtLabels,
          validations: validationsRes.rows,
          profileMap,
          currentUserId,
          isAdmin,
          lookbackMonths: LOOKBACK_MONTHS,
        });

        setTableMissing(validationsRes.tableMissing);
        setSuggestions(built);
        setNotFound(missing);

        if (isAdmin) {
          // Admin: pré-seleciona sugestões não atribuídas, não recusadas e com confiança >= 60% (ou já confirmadas pelo usuário)
          const preSelected = built
            .filter(
              (s) =>
                (!s.isFullyAssigned || (!s.currentAlias && !!s.suggestedAlias)) &&
                s.overallValidation !== "rejected" &&
                (s.overallValidation === "confirmed" || s.confidence >= 60)
            )
            .map((s) => s.txId);
          setSelected(new Set(preSelected));
        } else {
          // Usuário comum: inicializa decisões com o estado atual salvo
          const init: Record<string, ValidationDecision> = {};
          for (const s of [...built, ...missing]) {
            init[s.txId] = s.myValidation;
          }
          setInitialDecisions(init);
          setDraftDecisions(init);
          const pendingCount = built.filter((s) => s.myValidation === "pending").length;
          setUserStatusFilter(pendingCount > 0 ? "pending" : "all");
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[BatchRecover]", err);
          toast.error("Erro ao analisar histórico: " + msg);
        }
      }
      if (!cancelled) setLoading(false);
    };

    analyze();
    return () => {
      cancelled = true;
    };
  }, [open, statementId, transactions, profileMap, currentUserId, isAdmin]);

  // ── Admin Derived Data ──
  const adminUserSummary = useMemo(() => {
    const map: Record<string, { count: number; total: number }> = {};
    for (const s of suggestions) {
      for (const u of s.users) {
        if (!map[u.userId]) map[u.userId] = { count: 0, total: 0 };
        map[u.userId].count += 1;
        map[u.userId].total += u.share;
      }
    }
    return Object.entries(map)
      .map(([userId, v]) => ({ userId, name: profileMap[userId] || "Desconhecido", ...v }))
      .sort((a, b) => b.total - a.total);
  }, [suggestions, profileMap]);

  const adminValidationCounts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let rejected = 0;
    for (const s of suggestions) {
      if (s.overallValidation === "rejected") rejected += 1;
      else if (s.overallValidation === "confirmed") confirmed += 1;
      else pending += 1;
    }
    return { pending, confirmed, rejected };
  }, [suggestions]);

  const splitCount = suggestions.filter((s) => s.users.length > 1).length;
  const aliasOnlyCount = suggestions.filter((s) => s.users.length === 0).length;

  // ── Regular User Derived Data ──
  const userCounts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let rejected = 0;
    let confirmedTotal = 0;
    for (const s of suggestions) {
      const dec = draftDecisions[s.txId] ?? s.myValidation;
      if (dec === "confirmed") {
        confirmed += 1;
        confirmedTotal += s.myShare;
      } else if (dec === "rejected") {
        rejected += 1;
      } else {
        pending += 1;
      }
    }
    // Include claimed notFound items in confirmed total
    for (const s of notFound) {
      const dec = draftDecisions[s.txId] ?? "pending";
      if (dec === "confirmed") {
        confirmed += 1;
        confirmedTotal += s.myShare;
      } else if (dec === "rejected") {
        rejected += 1;
      }
    }
    return { pending, confirmed, rejected, confirmedTotal };
  }, [suggestions, notFound, draftDecisions]);

  const visible = useMemo(() => {
    if (isAdmin) {
      let list = suggestions;
      if (userFilter === "__split__") {
        list = list.filter((s) => s.users.length > 1);
      } else if (userFilter === "__alias__") {
        list = list.filter((s) => s.users.length === 0);
      } else if (userFilter !== "all") {
        list = list.filter(
          (s) => s.users.some((u) => u.userId === userFilter) || s.rejections.some((r) => r.userId === userFilter)
        );
      }

      if (adminStatusFilter === "pending") {
        list = list.filter((s) => s.overallValidation === "pending" || s.overallValidation === "partial");
      } else if (adminStatusFilter === "confirmed") {
        list = list.filter((s) => s.overallValidation === "confirmed");
      } else if (adminStatusFilter === "rejected") {
        list = list.filter((s) => s.overallValidation === "rejected");
      }
      return list;
    }

    // Regular user filtering
    if (userStatusFilter === "all") return suggestions;
    return suggestions.filter((s) => (draftDecisions[s.txId] ?? s.myValidation) === userStatusFilter);
  }, [isAdmin, suggestions, userFilter, adminStatusFilter, userStatusFilter, draftDecisions]);

  // ── Admin selection helpers ──
  const adminActionableVisible = useMemo(
    () => visible.filter((s) => !s.isFullyAssigned || (!s.currentAlias && !!s.suggestedAlias)),
    [visible]
  );

  const allVisibleSelected =
    adminActionableVisible.length > 0 && adminActionableVisible.every((s) => selected.has(s.txId));

  const toggleAdminSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAllVisibleAdmin = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) adminActionableVisible.forEach((s) => next.delete(s.txId));
      else adminActionableVisible.forEach((s) => next.add(s.txId));
      return next;
    });

  const selectedAdminList = suggestions.filter((s) => selected.has(s.txId));
  const selectedAdminTotal = selectedAdminList.reduce((sum, x) => sum + (x.users.length > 0 ? x.amount : 0), 0);

  // ── User decision helpers ──
  const setUserDecision = (txId: string, decision: ValidationStatus) => {
    setDraftDecisions((prev) => {
      const current = prev[txId] ?? "pending";
      return { ...prev, [txId]: current === decision ? "pending" : decision };
    });
  };

  const confirmVisibleForUser = (minConfidence = 0) => {
    setDraftDecisions((prev) => {
      const next = { ...prev };
      for (const s of visible) {
        if ((next[s.txId] ?? s.myValidation) === "pending" && s.confidence >= minConfidence) {
          next[s.txId] = "confirmed";
        }
      }
      return next;
    });
  };

  const changedDecisions = useMemo(() => {
    if (isAdmin) return [];
    const allItems = [...suggestions, ...notFound];
    return allItems.filter((s) => {
      const init = initialDecisions[s.txId] ?? "pending";
      const cur = draftDecisions[s.txId] ?? "pending";
      return init !== cur;
    });
  }, [isAdmin, suggestions, notFound, initialDecisions, draftDecisions]);

  const invalidateAll = () => {
    for (const k of INVALIDATE_KEYS) {
      queryClient.invalidateQueries({ queryKey: [k] });
    }
  };

  // ── Apply: Regular User Validation Save ──
  const handleUserSave = async () => {
    if (!currentUserId || changedDecisions.length === 0) return;
    setApplying(true);
    try {
      const toConfirm: BatchSuggestion[] = [];
      const toRemoveAssign: BatchSuggestion[] = [];
      const validationUpdates: { transaction_id: string; user_id: string; status: ValidationStatus | null }[] = [];

      for (const s of changedDecisions) {
        const decision = draftDecisions[s.txId] ?? "pending";
        if (decision === "confirmed") {
          toConfirm.push(s);
          validationUpdates.push({ transaction_id: s.txId, user_id: currentUserId, status: "confirmed" });
        } else if (decision === "rejected") {
          toRemoveAssign.push(s);
          validationUpdates.push({ transaction_id: s.txId, user_id: currentUserId, status: "rejected" });
        } else {
          toRemoveAssign.push(s);
          validationUpdates.push({ transaction_id: s.txId, user_id: currentUserId, status: null });
        }
      }

      // 1. Remover atribuições apenas deste usuário para os itens recusados/limpos (ou antes de reinserir os confirmados)
      const txIdsToClearMine = [...toConfirm, ...toRemoveAssign].map((s) => s.txId);
      if (txIdsToClearMine.length > 0) {
        const { error: delErr } = await supabase
          .from("transaction_assignments")
          .delete()
          .eq("user_id", currentUserId)
          .in("transaction_id", txIdsToClearMine);
        if (delErr) throw delErr;
      }

      // 2. Inserir apenas a cota deste usuário para os itens confirmados ("É meu")
      if (toConfirm.length > 0) {
        const assignRows = toConfirm.map((s) => ({
          transaction_id: s.txId,
          user_id: currentUserId,
          share_amount: s.myShare,
        }));
        for (let i = 0; i < assignRows.length; i += 500) {
          const { error: insErr } = await supabase
            .from("transaction_assignments")
            .insert(assignRows.slice(i, i + 500));
          if (insErr) throw insErr;
        }

        // Aplicar apelido sugerido quando ausente
        const aliasGroups = new Map<string, string[]>();
        for (const s of toConfirm) {
          if (s.suggestedAlias && !s.currentAlias) {
            const list = aliasGroups.get(s.suggestedAlias) || [];
            list.push(s.txId);
            aliasGroups.set(s.suggestedAlias, list);
          }
        }
        for (const [alias, ids] of aliasGroups) {
          const { error: aliasErr } = await supabase.from("transactions").update({ alias }).in("id", ids);
          if (aliasErr) throw aliasErr;
        }
      }

      // 3. Registrar validações ("confirmed" / "rejected" / limpar)
      const valRes = await saveUserValidations(validationUpdates);

      toast.success(
        `Validações salvas: ${toConfirm.length} confirmada${toConfirm.length !== 1 ? "s" : ""}${
          toRemoveAssign.length > 0 ? `, ${toRemoveAssign.length} recusada/removida${toRemoveAssign.length !== 1 ? "s" : ""}` : ""
        }!`
      );
      if (valRes.tableMissing) {
        toast.info("Recusas salvas localmente neste navegador (execute a migração no Supabase para sincronizar com o Admin).");
      }

      invalidateAll();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Erro ao salvar validações: " + msg);
    }
    setApplying(false);
  };

  // ── Apply: Admin Batch Apply ──
  const handleAdminApply = async () => {
    if (selectedAdminList.length === 0) return;
    setApplying(true);
    try {
      const rowsToInsert: { transaction_id: string; user_id: string; share_amount: number }[] = [];

      for (const s of selectedAdminList) {
        if (s.isFullyAssigned || s.users.length === 0) continue;
        // Só aplica usuários que ainda não estão atribuídos e não recusaram ("Não é meu")
        const missingUsers = s.users.filter((u) => !u.alreadyAssigned && u.validationStatus !== "rejected");
        for (const u of missingUsers) {
          rowsToInsert.push({
            transaction_id: s.txId,
            user_id: u.userId,
            share_amount: u.share,
          });
        }
      }

      if (rowsToInsert.length > 0) {
        for (let i = 0; i < rowsToInsert.length; i += 500) {
          const { error } = await supabase
            .from("transaction_assignments")
            .insert(rowsToInsert.slice(i, i + 500));
          if (error) throw error;
        }
      }

      // Apelidos agrupados por valor
      const aliasGroups = new Map<string, string[]>();
      for (const s of selectedAdminList) {
        if (s.suggestedAlias && !s.currentAlias) {
          const list = aliasGroups.get(s.suggestedAlias) || [];
          list.push(s.txId);
          aliasGroups.set(s.suggestedAlias, list);
        }
      }
      for (const [alias, ids] of aliasGroups) {
        const { error } = await supabase.from("transactions").update({ alias }).in("id", ids);
        if (error) throw error;
      }

      toast.success(`Histórico aplicado em ${selectedAdminList.length} lançamento${selectedAdminList.length !== 1 ? "s" : ""}!`);
      invalidateAll();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Erro ao aplicar: " + msg);
    }
    setApplying(false);
  };

  const copyMigrationSql = async () => {
    try {
      await navigator.clipboard.writeText(TRANSACTION_VALIDATIONS_SQL);
      toast.success("SQL copiado! Cole no SQL Editor do Supabase para ativar a sincronização entre usuários.");
    } catch {
      toast.error("Não foi possível copiar automaticamente.");
    }
  };

  const renderCardHolderTag = (cardHolder: string | null) => {
    if (!cardHolder) return null;
    return (
      <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-md bg-muted/70 border border-border/70 text-[11px] text-muted-foreground">
        <UserCircle className="w-3 h-3 shrink-0 text-primary/70" />
        <span className="truncate">
          Responsável: <span className="font-medium text-foreground">{cardHolder}</span>
        </span>
      </div>
    );
  };

  const renderAdminUserChip = (u: BatchSuggestion["users"][number]) => {
    const name = profileMap[u.userId] || "Desconhecido";
    const c = userColorMap[u.userId] || USER_COLORS[0];
    const firstName = name.split(" ")[0];

    return (
      <span
        key={u.userId}
        className={`inline-flex items-center gap-1.5 rounded-full pl-1 pr-2.5 py-0.5 text-[11px] border ${
          u.validationStatus === "rejected"
            ? "bg-rose-500/10 border-rose-500/30 text-rose-700 line-through"
            : u.validationStatus === "confirmed"
            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700"
            : `${c.bg} ${c.border}`
        }`}
      >
        <UserAvatar
          name={name}
          avatarUrl={avatarMap[u.userId]}
          colorScheme={c}
          size="xs"
        />
        <span className="font-medium">{firstName}</span>
        <span className="font-semibold">R$ {formatBRL(u.share)}</span>
        {u.validationStatus === "confirmed" && (
          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700" title="Validado pelo usuário">
            <Check className="w-3 h-3" /> Validado
          </span>
        )}
        {u.validationStatus === "rejected" && (
          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-rose-700 no-underline" title="Usuário marcou 'Não é meu'">
            <X className="w-3 h-3" /> Não é meu
          </span>
        )}
        {u.validationStatus === "pending" && (
          <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground" title="Aguardando validação do usuário">
            <Clock className="w-2.5 h-2.5" /> Aguardando
          </span>
        )}
      </span>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl p-0 overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="gradient-primary p-5 shrink-0">
          <DialogHeader>
            <DialogTitle className="text-white text-lg font-heading font-bold flex items-center gap-2">
              <div className="p-1.5 rounded-full bg-white/15 backdrop-blur-sm">
                {isAdmin ? <History className="w-5 h-5 text-white" /> : <UserCheck className="w-5 h-5 text-white" />}
              </div>
              {isAdmin ? "Recuperar Histórico e Validações (Todos)" : "Validar Minhas Transações"}
            </DialogTitle>
            <DialogDescription className="text-white/75 text-sm mt-1">
              {isAdmin
                ? `Visão geral de todos os usuários nos últimos ${LOOKBACK_MONTHS} meses. Acompanhe o que cada pessoa validou ("É meu" / "Não é meu") ou aplique sugestões em lote.`
                : `Sugestões baseadas no histórico dos últimos ${LOOKBACK_MONTHS} meses. Valide abaixo o que realmente pertence a você.`}
            </DialogDescription>
          </DialogHeader>

          {!loading && (suggestions.length > 0 || notFound.length > 0) && (
            <div className={`grid gap-2 mt-4 ${isAdmin ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`}>
              {isAdmin ? (
                <>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">Sugestões</p>
                    <p className="text-lg font-heading font-bold text-white">{suggestions.length}</p>
                  </div>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">Confirmados</p>
                    <p className="text-lg font-heading font-bold text-emerald-200">{adminValidationCounts.confirmed}</p>
                  </div>
                  <div className={`rounded-xl p-2.5 border ${adminValidationCounts.rejected > 0 ? "bg-rose-500/25 border-rose-300/40" : "bg-white/10 border-white/10"}`}>
                    <p className="text-white/80 text-[10px] uppercase font-medium">Recusados</p>
                    <p className="text-lg font-heading font-bold text-white">{adminValidationCounts.rejected}</p>
                  </div>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">Selecionado</p>
                    <p className="text-lg font-heading font-bold text-white">R$ {formatBRL(selectedAdminTotal)}</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">A validar</p>
                    <p className="text-lg font-heading font-bold text-white">{userCounts.pending}</p>
                  </div>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">É meu ({userCounts.confirmed})</p>
                    <p className="text-lg font-heading font-bold text-emerald-200">R$ {formatBRL(userCounts.confirmedTotal)}</p>
                  </div>
                  <div className="bg-white/10 rounded-xl p-2.5 border border-white/10">
                    <p className="text-white/70 text-[10px] uppercase font-medium">Não é meu</p>
                    <p className="text-lg font-heading font-bold text-rose-200">{userCounts.rejected}</p>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {tableMissing && isAdmin && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  A tabela <code>transaction_validations</code> ainda não foi criada no Supabase. Rode a migração para ver confirmações e recusas de outros usuários em tempo real.
                </span>
              </div>
              <Button size="sm" variant="outline" className="h-7 text-xs border-amber-400 shrink-0" onClick={copyMigrationSql}>
                <Copy className="w-3 h-3 mr-1" /> Copiar SQL
              </Button>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 space-y-3">
              <Loader2 className="w-8 h-8 text-primary animate-spin" />
              <p className="text-sm text-muted-foreground">Analisando o histórico das faturas...</p>
            </div>
          ) : suggestions.length === 0 && notFound.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 space-y-3 text-center">
              <div className="p-3 rounded-full bg-emerald-500/10">
                <ShieldCheck className="w-6 h-6 text-emerald-600" />
              </div>
              <p className="text-sm text-muted-foreground">
                {isAdmin
                  ? "Todos os lançamentos desta fatura já estão atribuídos e com apelido. 🎉"
                  : "Não há lançamentos pendentes sugeridos para você nesta fatura. 🎉"}
              </p>
            </div>
          ) : (
            <>
              {/* ── Filtros Admin ── */}
              {isAdmin && suggestions.length > 0 && (
                <div className="space-y-3">
                  {/* Filtro por usuário */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      <Users className="w-3.5 h-3.5" /> Filtrar por usuário
                    </div>
                    <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
                      <button
                        onClick={() => setUserFilter("all")}
                        className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium border transition-all ${
                          userFilter === "all" ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:bg-muted/40"
                        }`}
                      >
                        <Layers className="w-3.5 h-3.5" /> Todos ({suggestions.length})
                      </button>
                      {adminUserSummary.map((u) => {
                        const c = userColorMap[u.userId] || USER_COLORS[0];
                        const isSel = userFilter === u.userId;
                        return (
                          <button
                            key={u.userId}
                            onClick={() => setUserFilter(isSel ? "all" : u.userId)}
                            className={`shrink-0 inline-flex items-center gap-1.5 rounded-full pl-1.5 pr-3 py-1 text-xs font-medium border transition-all ${
                              isSel ? `${c.border} ${c.bg} ${c.text}` : "border-border bg-card text-foreground hover:bg-muted/40"
                            }`}
                          >
                            <UserAvatar
                              name={u.name}
                              avatarUrl={avatarMap[u.userId]}
                              colorScheme={c}
                              size="xs"
                            />
                            {u.name.split(" ")[0]}
                            <span className="text-muted-foreground">· {u.count} · R$ {formatBRL(u.total)}</span>
                          </button>
                        );
                      })}
                      {splitCount > 0 && (
                        <button
                          onClick={() => setUserFilter(userFilter === "__split__" ? "all" : "__split__")}
                          className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium border transition-all ${
                            userFilter === "__split__" ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:bg-muted/40"
                          }`}
                        >
                          Divididos ({splitCount})
                        </button>
                      )}
                      {aliasOnlyCount > 0 && (
                        <button
                          onClick={() => setUserFilter(userFilter === "__alias__" ? "all" : "__alias__")}
                          className={`shrink-0 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium border transition-all ${
                            userFilter === "__alias__" ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:bg-muted/40"
                          }`}
                        >
                          <Tag className="w-3 h-3" /> Só apelido ({aliasOnlyCount})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Filtro por status de validação */}
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: "all", label: `Todos os status (${suggestions.length})` },
                        { id: "pending", label: `Aguardando validação (${adminValidationCounts.pending})` },
                        { id: "confirmed", label: `Confirmados (${adminValidationCounts.confirmed})` },
                        { id: "rejected", label: `Recusados - "Não é meu" (${adminValidationCounts.rejected})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        onClick={() => setAdminStatusFilter(tab.id)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border transition-all ${
                          adminStatusFilter === tab.id
                            ? tab.id === "rejected"
                              ? "border-rose-400 bg-rose-500/15 text-rose-700"
                              : tab.id === "confirmed"
                              ? "border-emerald-400 bg-emerald-500/15 text-emerald-700"
                              : "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* ── Filtros Usuário Comum ── */}
              {!isAdmin && suggestions.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: "pending", label: `A validar (${userCounts.pending})` },
                        { id: "confirmed", label: `É meu (${userCounts.confirmed})` },
                        { id: "rejected", label: `Não é meu (${userCounts.rejected})` },
                        { id: "all", label: `Todas (${suggestions.length})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        onClick={() => setUserStatusFilter(tab.id)}
                        className={`rounded-full px-3 py-1.5 text-xs font-medium border transition-all ${
                          userStatusFilter === tab.id
                            ? tab.id === "rejected"
                              ? "border-rose-400 bg-rose-500/15 text-rose-700"
                              : tab.id === "confirmed"
                              ? "border-emerald-400 bg-emerald-500/15 text-emerald-700"
                              : "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {visible.some((s) => (draftDecisions[s.txId] ?? s.myValidation) === "pending") && (
                    <div className="flex flex-wrap items-center gap-2">
                      {visible.some((s) => (draftDecisions[s.txId] ?? s.myValidation) === "pending" && s.confidence >= 80) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs border-emerald-300 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100"
                          onClick={() => confirmVisibleForUser(80)}
                        >
                          <Check className="w-3.5 h-3.5 mr-1" /> Confirmar confiança ≥ 80%
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => confirmVisibleForUser(0)}
                      >
                        <CheckCircle className="w-3.5 h-3.5 mr-1" /> Marcar visíveis como "É meu"
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* ── Barra Selecionar Todos (Admin) ── */}
              {isAdmin && adminActionableVisible.length > 0 && (
                <div className="flex items-center justify-between">
                  <button
                    onClick={toggleAllVisibleAdmin}
                    className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    <Checkbox checked={allVisibleSelected} onCheckedChange={toggleAllVisibleAdmin} />
                    {allVisibleSelected ? "Desmarcar visíveis" : "Selecionar visíveis"} ({adminActionableVisible.length})
                  </button>
                  <span className="text-[11px] text-muted-foreground">Pré-selecionadas: não recusadas com confiança ≥ 60%</span>
                </div>
              )}

              {/* ── Lista de Sugestões ── */}
              {suggestions.length > 0 && visible.length === 0 ? (
                <div className="text-center py-8 text-sm text-muted-foreground border border-dashed rounded-xl">
                  {isAdmin
                    ? "Nenhuma sugestão encontrada para os filtros selecionados."
                    : "Nenhum lançamento nesta aba. Confira as outras abas acima."}
                </div>
              ) : (
                <div className="space-y-2">
                  {visible.map((s) => {
                    const src = s.source ? SOURCE_CONFIG[s.source] : null;
                    const SrcIcon = src?.icon;
                    const confCls = s.confidence >= 80 ? "text-emerald-600" : s.confidence >= 60 ? "text-amber-600" : "text-rose-600";

                    if (isAdmin) {
                      const canApplyAdmin = !s.isFullyAssigned || (!s.currentAlias && !!s.suggestedAlias);
                      const isSel = selected.has(s.txId);
                      return (
                        <div
                          key={s.txId}
                          onClick={() => canApplyAdmin && toggleAdminSelect(s.txId)}
                          className={`rounded-xl border p-3 transition-colors ${canApplyAdmin ? "cursor-pointer" : ""} ${
                            s.overallValidation === "rejected"
                              ? "border-rose-300 bg-rose-500/5"
                              : isSel
                              ? "border-primary/50 bg-primary/5 ring-1 ring-primary/15"
                              : "border-border bg-card hover:bg-muted/30"
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            {canApplyAdmin ? (
                              <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                                <Checkbox checked={isSel} onCheckedChange={() => toggleAdminSelect(s.txId)} />
                              </div>
                            ) : (
                              <div className="pt-0.5">
                                <CheckCircle className="w-4 h-4 text-emerald-600" />
                              </div>
                            )}
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium break-words leading-tight">{s.description}</p>
                                  {renderCardHolderTag(s.cardHolder)}
                                  {s.suggestedAlias && (
                                    <p className="text-xs text-primary mt-0.5 flex items-center gap-1">
                                      <ArrowRight className="w-3 h-3" /> Apelido: <span className="font-semibold">{s.suggestedAlias}</span>
                                    </p>
                                  )}
                                  {s.currentAlias && (
                                    <p className="text-[11px] text-muted-foreground mt-0.5">Apelido atual: {s.currentAlias}</p>
                                  )}
                                </div>
                                <span className="text-sm font-heading font-bold whitespace-nowrap">R$ {formatBRL(s.amount)}</span>
                              </div>

                              {/* Chips de usuários com status de validação */}
                              <div className="flex flex-wrap items-center gap-1.5">
                                {s.users.map(renderAdminUserChip)}
                                {s.rejections
                                  .filter((r) => !s.users.some((u) => u.userId === r.userId))
                                  .map((r) => {
                                    const name = profileMap[r.userId] || "Usuário";
                                    return (
                                      <span
                                        key={`rej-${r.userId}`}
                                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] border bg-rose-500/10 border-rose-500/30 text-rose-700 font-medium"
                                      >
                                        <X className="w-3 h-3" /> {name.split(" ")[0]} marcou: Não é meu
                                      </span>
                                    );
                                  })}
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <div className="flex flex-wrap items-center gap-2">
                                  {src && SrcIcon && (
                                    <Badge variant="outline" className={`text-[10px] font-normal gap-1 ${src.cls}`}>
                                      <SrcIcon className="w-3 h-3" /> {src.label}
                                    </Badge>
                                  )}
                                  {s.originLabel && <span>{s.originLabel}</span>}
                                  {s.confidence > 0 && <span className={`font-semibold ${confCls}`}>{s.confidence}% confiança</span>}
                                </div>
                                {onAssignTransaction && (!s.isFullyAssigned || s.overallValidation === "rejected") && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-[11px]"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onAssignTransaction({
                                        id: s.txId,
                                        amount: s.amount,
                                        description: s.currentAlias || s.suggestedAlias || s.description,
                                      });
                                    }}
                                  >
                                    {s.overallValidation === "rejected" ? "Reatribuir" : "Atribuir"}
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    // ── Card para Usuário Comum ("É meu" vs "Não é meu") ──
                    const decision = draftDecisions[s.txId] ?? s.myValidation;
                    const isSplit = s.users.length > 1;
                    const otherUsers = s.users.filter((u) => u.userId !== currentUserId);

                    return (
                      <div
                        key={s.txId}
                        className={`rounded-xl border p-3 transition-colors ${
                          decision === "confirmed"
                            ? "border-emerald-400 bg-emerald-500/5 ring-1 ring-emerald-500/15"
                            : decision === "rejected"
                            ? "border-rose-300 bg-rose-500/5 opacity-80"
                            : "border-border bg-card"
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-medium break-words leading-tight">{s.description}</p>
                              {renderCardHolderTag(s.cardHolder)}
                              {(s.currentAlias || s.suggestedAlias) && (
                                <p className="text-xs text-primary mt-0.5 flex items-center gap-1">
                                  <ArrowRight className="w-3 h-3" />{" "}
                                  {s.currentAlias ? `Apelido: ${s.currentAlias}` : `Apelido sugerido: ${s.suggestedAlias}`}
                                </p>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <span className="text-sm font-heading font-bold whitespace-nowrap">
                                R$ {formatBRL(s.myShare)}
                              </span>
                              {isSplit && Math.abs(s.myShare - s.amount) > 0.01 && (
                                <p className="text-[10px] text-muted-foreground whitespace-nowrap">
                                  sua parte de R$ {formatBRL(s.amount)}
                                </p>
                              )}
                            </div>
                          </div>

                          {isSplit && otherUsers.length > 0 && (
                            <p className="text-[11px] text-muted-foreground">
                              Dividido com:{" "}
                              {otherUsers.map((u) => (profileMap[u.userId] || "Usuário").split(" ")[0]).join(", ")}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              {src && SrcIcon && (
                                <Badge variant="outline" className={`text-[10px] font-normal gap-1 ${src.cls}`}>
                                  <SrcIcon className="w-3 h-3" /> {src.label}
                                </Badge>
                              )}
                              {s.originLabel && <span>{s.originLabel}</span>}
                              {s.confidence > 0 && <span className={`font-semibold ${confCls}`}>{s.confidence}%</span>}
                            </div>

                            {/* Botões de validação "É meu" / "Não é meu" */}
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant={decision === "confirmed" ? "default" : "outline"}
                                className={`h-7 px-2.5 text-xs gap-1 ${
                                  decision === "confirmed"
                                    ? "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600"
                                    : "border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                                }`}
                                onClick={() => setUserDecision(s.txId, "confirmed")}
                              >
                                <Check className="w-3.5 h-3.5" /> É meu
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant={decision === "rejected" ? "destructive" : "outline"}
                                className={`h-7 px-2.5 text-xs gap-1 ${
                                  decision === "rejected"
                                    ? ""
                                    : "border-rose-300 text-rose-700 hover:bg-rose-50"
                                }`}
                                onClick={() => setUserDecision(s.txId, "rejected")}
                              >
                                <X className="w-3.5 h-3.5" /> Não é meu
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Sem histórico */}
          {!loading && notFound.length > 0 && (
            <div className="rounded-xl border border-dashed border-border">
              <button
                onClick={() => setShowNotFound((v) => !v)}
                className="w-full flex items-center justify-between p-3 text-xs font-medium text-muted-foreground"
              >
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5" />{" "}
                  {isAdmin
                    ? `${notFound.length} lançamento${notFound.length !== 1 ? "s" : ""} sem histórico — atribuir manualmente`
                    : `${notFound.length} lançamento${notFound.length !== 1 ? "s" : ""} sem histórico — algum é seu?`}
                </span>
                <span>{showNotFound ? "Ocultar" : "Ver"}</span>
              </button>
              {showNotFound && (
                <div className="border-t border-border divide-y divide-border/50">
                  {notFound.map((s) => {
                    const dec = draftDecisions[s.txId] ?? "pending";
                    return (
                      <div key={s.txId} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{s.description}</p>
                          {renderCardHolderTag(s.cardHolder)}
                        </div>
                        <span className="font-semibold whitespace-nowrap">R$ {formatBRL(s.amount)}</span>
                        {isAdmin && onAssignTransaction && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px] shrink-0"
                            onClick={() =>
                              onAssignTransaction({
                                id: s.txId,
                                amount: s.amount,
                                description: s.currentAlias || s.description,
                              })
                            }
                          >
                            Atribuir
                          </Button>
                        )}
                        {!isAdmin && (
                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              variant={dec === "confirmed" ? "default" : "outline"}
                              className={`h-6 px-2 text-[11px] ${
                                dec === "confirmed"
                                  ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                                  : "border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                              }`}
                              onClick={() => setUserDecision(s.txId, "confirmed")}
                            >
                              É meu
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={dec === "rejected" ? "destructive" : "outline"}
                              className={`h-6 px-2 text-[11px] ${
                                dec === "rejected" ? "" : "border-rose-300 text-rose-700 hover:bg-rose-50"
                              }`}
                              onClick={() => setUserDecision(s.txId, "rejected")}
                            >
                              Não é
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-border p-4 flex items-center justify-between gap-3 bg-card">
          {isAdmin ? (
            <>
              <p className="text-xs text-muted-foreground">
                {selectedAdminList.length} selecionada{selectedAdminList.length !== 1 ? "s" : ""}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => onOpenChange(false)} disabled={applying}>
                  Fechar
                </Button>
                <Button onClick={handleAdminApply} disabled={applying || loading || selectedAdminList.length === 0}>
                  {applying ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Aplicando...
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4 mr-2" /> Aplicar {selectedAdminList.length > 0 ? selectedAdminList.length : ""}
                    </>
                  )}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {changedDecisions.length > 0
                  ? `${changedDecisions.length} alteraç${changedDecisions.length === 1 ? "ão pendente" : "ões pendentes"}`
                  : "Marque 'É meu' ou 'Não é meu' acima"}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => onOpenChange(false)} disabled={applying}>
                  Cancelar
                </Button>
                <Button onClick={handleUserSave} disabled={applying || loading || changedDecisions.length === 0}>
                  {applying ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Salvando...
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4 mr-2" /> Salvar Validações ({changedDecisions.length})
                    </>
                  )}
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
