import { useState, useMemo, useCallback, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Wallet, CreditCard, Plus, Pencil, Trash2, CheckCircle, TrendingUp,
  Calendar, FileText, AlertTriangle, Calculator, ChevronRight, X, StickyNote,
  CircleDollarSign, Percent, Users, User, ChevronLeft, Receipt, Layers
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

const MONTHS = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const MONTHS_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const USER_COLORS = [
  { bg: "bg-violet-500/15", text: "text-violet-600", border: "border-violet-500/25", ring: "ring-violet-500/20" },
  { bg: "bg-sky-500/15", text: "text-sky-600", border: "border-sky-500/25", ring: "ring-sky-500/20" },
  { bg: "bg-amber-500/15", text: "text-amber-600", border: "border-amber-500/25", ring: "ring-amber-500/20" },
  { bg: "bg-rose-500/15", text: "text-rose-600", border: "border-rose-500/25", ring: "ring-rose-500/20" },
  { bg: "bg-emerald-500/15", text: "text-emerald-600", border: "border-emerald-500/25", ring: "ring-emerald-500/20" },
  { bg: "bg-indigo-500/15", text: "text-indigo-600", border: "border-indigo-500/25", ring: "ring-indigo-500/20" },
];

function getInitials(name: string) {
  return name.split(" ").map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
}

type PaymentRow = {
  id: string;
  statement_id: string;
  amount_paid: number;
  payment_date: string | null;
  notes: string | null;
  created_by: string | null;
  paid_by_user_id: string | null;
  created_at: string;
  updated_at: string;
};

type StatementWithCard = {
  id: string;
  card_id: string;
  month: number;
  year: number;
  total_fatura: number;
  previous_balance: number;
  status: string;
  file_name: string | null;
  credit_cards: { name: string; interest_rate: number } | null;
};

export default function PaymentsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // "all" or specific card_id
  const [selectedCardId, setSelectedCardId] = useState<string>("all");
  // Month key "YYYY-MM"
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>("");

  const [paymentDialog, setPaymentDialog] = useState<{
    open: boolean;
    statementId: string;
    totalFatura: number;
    monthLabel: string;
    cardName: string;
    preselectedUserId?: string;
    suggestedAmount?: number;
  }>({ open: false, statementId: "", totalFatura: 0, monthLabel: "", cardName: "" });

  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payNotes, setPayNotes] = useState("");
  const [payPaidBy, setPayPaidBy] = useState<string>("");

  // Editing state
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editNotes, setEditNotes] = useState("");

  // Simulator state
  const [simMonths, setSimMonths] = useState(6);
  const [simRateOverride, setSimRateOverride] = useState<string>("");

  // ── 1. Fetch Cards ──
  const { data: cards } = useQuery({
    queryKey: ["credit-cards"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("credit_cards")
        .select("*")
        .order("name");
      if (error) {
        console.warn("Error fetching cards:", error.message);
        return [];
      }
      return data ?? [];
    },
  });

  // ── 2. Fetch All Statements (Completed) ──
  const { data: allStatements = [], isLoading: isLoadingStatements } = useQuery({
    queryKey: ["payment-all-statements"],
    queryFn: async () => {
      let result = await supabase
        .from("statements")
        .select("*, credit_cards(name, interest_rate)")
        .eq("status", "completed")
        .order("year", { ascending: false })
        .order("month", { ascending: false });

      if (result.error) {
        const fallback = await supabase
          .from("statements")
          .select("*, credit_cards(name)")
          .eq("status", "completed")
          .order("year", { ascending: false })
          .order("month", { ascending: false });
        return (fallback.data ?? []) as unknown as StatementWithCard[];
      }

      return (result.data ?? []) as StatementWithCard[];
    },
  });

  // Statements filtered by selectedCardId ("all" or specific card)
  const filteredStatements = useMemo(() => {
    if (selectedCardId === "all") return allStatements;
    return allStatements.filter((s) => s.card_id === selectedCardId);
  }, [allStatements, selectedCardId]);

  // Group filtered statements by Month/Year (desc)
  const monthGroups = useMemo(() => {
    const map = new Map<string, { key: string; month: number; year: number; label: string; statements: StatementWithCard[] }>();
    for (const s of filteredStatements) {
      const key = `${s.year}-${String(s.month).padStart(2, "0")}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          month: s.month,
          year: s.year,
          label: `${MONTHS[s.month - 1]} ${s.year}`,
          statements: [],
        });
      }
      map.get(key)!.statements.push(s);
    }
    const groups = Array.from(map.values());
    groups.sort((a, b) => (a.year !== b.year ? b.year - a.year : b.month - a.month));
    return groups;
  }, [filteredStatements]);

  // Auto-select latest month when available or when card changes
  useEffect(() => {
    if (monthGroups.length > 0) {
      const exists = monthGroups.some((g) => g.key === selectedMonthKey);
      if (!exists) {
        setSelectedMonthKey(monthGroups[0].key);
      }
    } else {
      setSelectedMonthKey("");
    }
  }, [monthGroups, selectedMonthKey]);

  // Current active month group
  const currentMonthGroup = useMemo(() => {
    if (!monthGroups || monthGroups.length === 0) return null;
    return monthGroups.find((g) => g.key === selectedMonthKey) || monthGroups[0] || null;
  }, [monthGroups, selectedMonthKey]);

  // Statement IDs of the active month (1 statement if specific card, or multiple if "all")
  const activeStatementIds = useMemo(() => {
    return (currentMonthGroup?.statements ?? []).map((s) => s.id);
  }, [currentMonthGroup]);

  // ── 3. Fetch Profiles ──
  const { data: profiles } = useQuery({
    queryKey: ["all-profiles"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("user_id, full_name");
      return data ?? [];
    },
  });

  const profileMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of profiles ?? []) map[p.user_id] = p.full_name;
    return map;
  }, [profiles]);

  const userColorMap = useMemo(() => {
    const map: Record<string, typeof USER_COLORS[0]> = {};
    Object.keys(profileMap).forEach((uid, i) => {
      map[uid] = USER_COLORS[i % USER_COLORS.length];
    });
    return map;
  }, [profileMap]);

  // ── 4. Fetch Transactions for the Active Statement(s) ──
  // Scoped to activeStatementIds so PostgREST 1000-row limit never cuts off data!
  const { data: transactions, isLoading: isLoadingTxs } = useQuery({
    queryKey: ["statement-txs-payments", activeStatementIds],
    queryFn: async () => {
      if (activeStatementIds.length === 0) return [];
      const { data, error } = await supabase
        .from("transactions")
        .select("id, amount, type, description, statement_id, card_holder, transaction_assignments(user_id, share_amount)")
        .in("statement_id", activeStatementIds)
        .limit(5000);

      if (error) throw error;
      return data ?? [];
    },
    enabled: activeStatementIds.length > 0,
  });

  // ── 5. Fetch Payments for Active Statement(s) ──
  const { data: currentPayments } = useQuery({
    queryKey: ["invoice-payments-current", activeStatementIds],
    queryFn: async () => {
      if (activeStatementIds.length === 0) return [];
      const { data, error } = await supabase
        .from("invoice_payments")
        .select("*")
        .in("statement_id", activeStatementIds)
        .order("payment_date", { ascending: false });

      if (error) throw error;
      return (data ?? []) as PaymentRow[];
    },
    enabled: activeStatementIds.length > 0,
  });

  // ── 6. Fetch Payments of all statements for quick pill indicators ──
  const allStmtIds = useMemo(() => allStatements.map((s) => s.id), [allStatements]);
  const { data: allPayments } = useQuery({
    queryKey: ["invoice-payments-all", allStmtIds.length],
    queryFn: async () => {
      if (allStmtIds.length === 0) return [];
      const { data } = await supabase
        .from("invoice_payments")
        .select("statement_id, amount_paid")
        .in("statement_id", allStmtIds);
      return (data ?? []) as { statement_id: string; amount_paid: number }[];
    },
    enabled: allStmtIds.length > 0,
  });

  const paidTotalsByStatement = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of allPayments ?? []) {
      map[p.statement_id] = (map[p.statement_id] || 0) + Number(p.amount_paid || 0);
    }
    return map;
  }, [allPayments]);

  // ── 7. Detailed Canonical Calculations ──
  // Exactly matching TransactionsPage logic for 100% data fidelity
  const summary = useMemo(() => {
    if (!currentMonthGroup) return null;

    let purchasesPositive = 0;
    let purchasesNegative = 0;
    let interest = 0;
    const byUser: Record<string, { userId: string; name: string; assigned: number; txCount: number }> = {};
    let assignedTotal = 0;

    for (const t of transactions ?? []) {
      const amt = Number(t.amount) || 0;
      const type = t.type || "purchase";

      if (type === "payment") {
        continue;
      } else if (type === "interest") {
        interest += amt;
      } else {
        if (amt < 0) purchasesNegative += Math.abs(amt);
        else purchasesPositive += amt;
      }

      const assigns = (t as any).transaction_assignments;
      if (assigns && assigns.length > 0 && type !== "payment") {
        for (const a of assigns) {
          const uid = a.user_id;
          const share = Number(a.share_amount) || 0;
          const name = profileMap[uid] || "Sem nome";
          if (!byUser[uid]) byUser[uid] = { userId: uid, name, assigned: 0, txCount: 0 };
          byUser[uid].assigned += share;
          byUser[uid].txCount += 1;
          assignedTotal += share;
        }
      }
    }

    const purchases = purchasesPositive - purchasesNegative;
    const totalCharges = Math.round((purchases + interest) * 100) / 100;

    // Statement doc totals
    let previousBalance = 0;
    let totalFaturaDoc = 0;
    for (const s of currentMonthGroup.statements) {
      previousBalance += Number(s.previous_balance) || 0;
      totalFaturaDoc += Number(s.total_fatura) || 0;
    }

    // Canonical invoice total formula: total_fatura > 0 ? total_fatura : (previous_balance + totalCharges)
    const invoiceTotal = totalFaturaDoc > 0 ? totalFaturaDoc : Math.round((previousBalance + totalCharges) * 100) / 100;

    // Total registered payments for these statements
    const totalPaid = (currentPayments ?? []).reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);

    // Invoice Open Balance
    const invoiceOpenBalance = Math.max(0, Math.round((invoiceTotal - totalPaid) * 100) / 100);
    const percentPaid = invoiceTotal > 0 ? Math.min(100, (totalPaid / invoiceTotal) * 100) : 0;

    // Payments by user
    const paymentsByUser: Record<string, number> = {};
    for (const p of currentPayments ?? []) {
      if (p.paid_by_user_id) {
        paymentsByUser[p.paid_by_user_id] = (paymentsByUser[p.paid_by_user_id] || 0) + Number(p.amount_paid || 0);
      }
    }

    // Round assignedTotal
    const cleanAssignedTotal = Math.round(assignedTotal * 100) / 100;

    // Unassigned charges amount: total charges minus what was assigned to individuals
    const unassignedAmount = Math.max(0, Math.round((totalCharges - cleanAssignedTotal) * 100) / 100);

    // Combine users list (assigned, paid, open)
    const allUserIds = new Set([...Object.keys(byUser), ...Object.keys(paymentsByUser)]);
    let usersTotalPaid = 0;
    let usersTotalOpen = 0;

    const users = Array.from(allUserIds).map((uid) => {
      const assigned = Math.round((byUser[uid]?.assigned || 0) * 100) / 100;
      const paid = Math.round((paymentsByUser[uid] || 0) * 100) / 100;
      const open = Math.max(0, Math.round((assigned - paid) * 100) / 100);
      const userPctPaid = assigned > 0 ? Math.min(100, (paid / assigned) * 100) : (paid > 0 ? 100 : 0);

      usersTotalPaid += paid;
      usersTotalOpen += open;

      return {
        userId: uid,
        name: profileMap[uid] || byUser[uid]?.name || "Desconhecido",
        assigned,
        paid,
        open,
        percentPaid: userPctPaid,
        txCount: byUser[uid]?.txCount || 0,
      };
    }).sort((a, b) => b.open - a.open || b.assigned - a.assigned);

    usersTotalPaid = Math.round(usersTotalPaid * 100) / 100;
    usersTotalOpen = Math.round(usersTotalOpen * 100) / 100;

    return {
      monthLabel: currentMonthGroup.label,
      month: currentMonthGroup.month,
      year: currentMonthGroup.year,
      statements: currentMonthGroup.statements,
      invoiceTotal,
      totalCharges,
      purchases,
      interest,
      previousBalance,
      totalPaid,
      invoiceOpenBalance,
      percentPaid,
      assignedTotal: cleanAssignedTotal,
      unassignedAmount,
      users,
      usersTotalPaid,
      usersTotalOpen,
      payments: currentPayments ?? [],
    };
  }, [currentMonthGroup, transactions, currentPayments, profileMap]);

  // ── Mutations ──
  const createPayment = useMutation({
    mutationFn: async (payload: {
      statement_id: string;
      amount_paid: number;
      payment_date: string;
      notes: string;
      paid_by_user_id: string;
    }) => {
      const { error } = await supabase.from("invoice_payments").insert({
        ...payload,
        created_by: user?.id,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-current"] });
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-all"] });
      toast.success("Pagamento registrado com sucesso!");
      setPaymentDialog({ open: false, statementId: "", totalFatura: 0, monthLabel: "", cardName: "" });
      setPayAmount("");
      setPayNotes("");
      setPayPaidBy("");
    },
    onError: (e: any) => toast.error("Erro: " + e.message),
  });

  const updatePayment = useMutation({
    mutationFn: async ({
      id,
      amount_paid,
      notes,
    }: {
      id: string;
      amount_paid: number;
      notes: string | null;
    }) => {
      const { error } = await supabase
        .from("invoice_payments")
        .update({ amount_paid, notes })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-current"] });
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-all"] });
      toast.success("Pagamento atualizado!");
      setEditingPaymentId(null);
    },
    onError: (e: any) => toast.error("Erro: " + e.message),
  });

  const deletePayment = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("invoice_payments")
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-current"] });
      queryClient.invalidateQueries({ queryKey: ["invoice-payments-all"] });
      toast.success("Pagamento removido!");
    },
    onError: (e: any) => toast.error("Erro: " + e.message),
  });

  // ── Handlers ──
  const openPaymentDialog = useCallback(
    (statementId: string, totalFatura: number, monthLabel: string, cardName: string, preselectedUserId?: string, suggestedAmount?: number) => {
      setPaymentDialog({
        open: true,
        statementId,
        totalFatura,
        monthLabel,
        cardName,
        preselectedUserId,
        suggestedAmount,
      });
      setPayAmount(suggestedAmount ? suggestedAmount.toFixed(2).replace(".", ",") : "");
      setPayDate(new Date().toISOString().slice(0, 10));
      setPayNotes("");
      setPayPaidBy(preselectedUserId || "");
    },
    []
  );

  const handleSubmitPayment = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const amount = parseFloat(payAmount.replace(/\./g, "").replace(",", "."));
      if (isNaN(amount) || amount <= 0) {
        toast.error("Informe um valor válido");
        return;
      }
      if (!payPaidBy) {
        toast.error("Selecione quem realizou o pagamento");
        return;
      }
      createPayment.mutate({
        statement_id: paymentDialog.statementId,
        amount_paid: amount,
        payment_date: payDate,
        notes: payNotes.trim() || "",
        paid_by_user_id: payPaidBy,
      });
    },
    [payAmount, payDate, payNotes, payPaidBy, paymentDialog.statementId, createPayment]
  );

  const startEditing = useCallback((payment: PaymentRow) => {
    setEditingPaymentId(payment.id);
    setEditAmount(String(payment.amount_paid));
    setEditNotes(payment.notes || "");
  }, []);

  const handleSaveEdit = useCallback(() => {
    if (!editingPaymentId) return;
    const amount = parseFloat(editAmount.replace(/\./g, "").replace(",", "."));
    if (isNaN(amount) || amount <= 0) {
      toast.error("Informe um valor válido");
      return;
    }
    updatePayment.mutate({
      id: editingPaymentId,
      amount_paid: amount,
      notes: editNotes.trim() || null,
    });
  }, [editingPaymentId, editAmount, editNotes, updatePayment]);

  // Month navigation (older / newer)
  const currentMonthIdx = monthGroups.findIndex((g) => g.key === selectedMonthKey);
  const canGoNewer = currentMonthIdx > 0;
  const canGoOlder = currentMonthIdx >= 0 && currentMonthIdx < monthGroups.length - 1;

  const goNewer = () => {
    if (canGoNewer) setSelectedMonthKey(monthGroups[currentMonthIdx - 1].key);
  };

  const goOlder = () => {
    if (canGoOlder) setSelectedMonthKey(monthGroups[currentMonthIdx + 1].key);
  };

  // Interest Simulator calculation
  const selectedCard = cards?.find((c) => c.id === selectedCardId);
  const cardInterestRate = selectedCard?.interest_rate ? Number(selectedCard.interest_rate) : 0;
  const effectiveRate = simRateOverride !== "" ? parseFloat(simRateOverride) || 0 : cardInterestRate;

  const simulationData = useMemo(() => {
    const principal = summary?.invoiceOpenBalance || 0;
    if (principal <= 0 || effectiveRate <= 0) return [];
    const monthlyRate = effectiveRate / 100;
    const rows: { month: number; startBalance: number; interest: number; endBalance: number }[] = [];
    let balance = principal;
    for (let m = 1; m <= simMonths; m++) {
      const interest = balance * monthlyRate;
      const endBalance = balance + interest;
      rows.push({ month: m, startBalance: balance, interest, endBalance });
      balance = endBalance;
    }
    return rows;
  }, [summary?.invoiceOpenBalance, effectiveRate, simMonths]);

  return (
    <div className="space-y-5 md:space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl md:text-2xl font-heading font-bold">Pagamentos de Faturas</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          Acompanhe pagamentos, consulte o saldo em aberto e veja a divisão exata por pessoa
        </p>
      </div>

      {/* ── 1. Card Selector (includes "Todos os Cartões") ── */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Filtrar por Cartão
          </Label>
          {selectedCard && cardInterestRate > 0 && (
            <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">
              <Percent className="w-3 h-3 text-amber-600" />
              <span className="text-[10px] font-medium text-amber-700">
                Taxa: <span className="font-bold">{cardInterestRate.toFixed(2)}%</span> a.m.
              </span>
            </div>
          )}
        </div>
        <div className="flex overflow-x-auto gap-3 pb-1.5 -mx-4 px-4 sm:mx-0 sm:px-0 scrollbar-none snap-x">
          {/* Option: Consolidado (Todos os Cartões) */}
          <button
            onClick={() => setSelectedCardId("all")}
            className={`snap-center shrink-0 flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all w-[220px] sm:w-[240px] ${
              selectedCardId === "all"
                ? "bg-primary/5 border-primary ring-1 ring-primary/20 shadow-sm"
                : "bg-card border-border hover:border-primary/30 hover:bg-muted/50"
            }`}
          >
            <div
              className={`p-2 rounded-full flex-shrink-0 ${
                selectedCardId === "all" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              <Layers className="w-5 h-5" />
            </div>
            <div className="flex-1 min-w-0">
              <p className={`font-semibold text-sm truncate ${selectedCardId === "all" ? "text-primary" : "text-foreground"}`}>
                Todos os Cartões
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Visão consolidada do mês
              </p>
            </div>
          </button>

          {/* Individual Cards */}
          {cards?.map((c) => {
            const isSelected = selectedCardId === c.id;
            return (
              <button
                key={c.id}
                onClick={() => setSelectedCardId(c.id)}
                className={`snap-center shrink-0 flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all w-[220px] sm:w-[240px] ${
                  isSelected
                    ? "bg-primary/5 border-primary ring-1 ring-primary/20 shadow-sm"
                    : "bg-card border-border hover:border-primary/30 hover:bg-muted/50"
                }`}
              >
                <div
                  className={`p-2 rounded-full flex-shrink-0 ${
                    isSelected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                  }`}
                >
                  <CreditCard className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className={`font-semibold text-sm truncate ${isSelected ? "text-primary" : "text-foreground"}`}>
                    {c.name}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 font-mono">
                    •••• {c.last_four_digits}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── 2. Month Selector & Quick Pills ── */}
      {monthGroups.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0"
              disabled={!canGoOlder}
              onClick={goOlder}
              title="Mês Anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>

            <div className="flex-1 min-w-0">
              <Select value={selectedMonthKey} onValueChange={setSelectedMonthKey}>
                <SelectTrigger className="w-full h-10 text-center font-heading font-semibold text-base">
                  <SelectValue placeholder="Selecione o mês da fatura" />
                </SelectTrigger>
                <SelectContent>
                  {monthGroups.map((g, idx) => {
                    const groupPaid = g.statements.reduce((sum, s) => sum + (paidTotalsByStatement[s.id] || 0), 0);
                    const groupDoc = g.statements.reduce((sum, s) => sum + (Number(s.total_fatura) || 0), 0);
                    const isPaid = groupDoc > 0 && groupPaid >= groupDoc - 0.01;

                    return (
                      <SelectItem key={g.key} value={g.key} className="text-sm font-medium">
                        <span className="flex items-center gap-2">
                          <span>{g.label}</span>
                          {idx === 0 && (
                            <span className="text-[10px] bg-primary/15 text-primary px-1.5 py-0.2 rounded font-bold uppercase">
                              Mais Recente
                            </span>
                          )}
                          {isPaid && (
                            <span className="text-[10px] text-emerald-600 font-bold">
                              ✓ Quitado
                            </span>
                          )}
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0"
              disabled={!canGoNewer}
              onClick={goNewer}
              title="Próximo Mês"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>

          {/* Month Quick Pills */}
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide -mx-4 px-4 md:mx-0 md:px-0">
            {monthGroups.map((g, idx) => {
              const isSelected = selectedMonthKey === g.key;
              const groupPaid = g.statements.reduce((sum, s) => sum + (paidTotalsByStatement[s.id] || 0), 0);
              const groupDoc = g.statements.reduce((sum, s) => sum + (Number(s.total_fatura) || 0), 0);
              const isPaid = groupDoc > 0 && groupPaid >= groupDoc - 0.01;

              return (
                <button
                  key={g.key}
                  onClick={() => setSelectedMonthKey(g.key)}
                  className={`flex-shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all ${
                    isSelected
                      ? "border-primary bg-primary/10 text-primary shadow-sm ring-1 ring-primary/20"
                      : isPaid
                        ? "border-emerald-300/50 bg-emerald-500/5 text-emerald-600 hover:bg-emerald-500/10"
                        : "border-border bg-card text-muted-foreground hover:border-muted-foreground/30 hover:bg-muted/40"
                  }`}
                >
                  <span>{MONTHS_SHORT[g.month - 1]}/{g.year}</span>
                  {idx === 0 && (
                    <span className="text-[9px] font-bold uppercase tracking-wide rounded-full px-1 py-0.2 bg-primary/15 text-primary">
                      Último
                    </span>
                  )}
                  {isPaid && <CheckCircle className="w-3 h-3 text-emerald-500" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── 3. Content Area ── */}
      {isLoadingStatements || isLoadingTxs ? (
        <div className="p-12 text-center text-muted-foreground">
          <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm">Carregando lançamentos e pagamentos da fatura...</p>
        </div>
      ) : summary ? (
        <div className="space-y-4">
          {/* Hero: Balance Summary */}
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} key={selectedMonthKey}>
            <Card className="shadow-elevated overflow-hidden border-0">
              <div className="gradient-primary p-5 sm:p-6 md:p-8">
                <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 sm:gap-4">
                  <div>
                    <div className="flex items-center gap-2 mb-1.5 sm:mb-2">
                      <div className="p-1.5 sm:p-2 rounded-full bg-white/15 backdrop-blur-sm">
                        <Wallet className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
                      </div>
                      <p className="text-white/80 text-xs sm:text-sm font-medium tracking-wide uppercase">
                        Saldo em Aberto — {summary.monthLabel}
                        {selectedCardId !== "all" && selectedCard && ` (${selectedCard.name})`}
                      </p>
                    </div>
                    <p className="text-3xl sm:text-4xl md:text-5xl font-heading font-bold text-white tracking-tight">
                      R$ {formatBRL(summary.invoiceOpenBalance)}
                    </p>
                    <p className="text-white/70 text-xs sm:text-sm mt-1.5 sm:mt-2">
                      Total da Fatura:{" "}
                      <span className="text-white font-semibold">R$ {formatBRL(summary.invoiceTotal)}</span>
                      {" · "}Total Pago:{" "}
                      <span className="text-white font-semibold">R$ {formatBRL(summary.totalPaid)}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2 sm:gap-3">
                    {summary.invoiceOpenBalance > 0 && summary.statements.length > 0 && (
                      <Button
                        size="sm"
                        className="bg-white text-primary hover:bg-white/90 font-semibold shadow-sm"
                        onClick={() => {
                          const primaryStmt = summary.statements[0];
                          openPaymentDialog(
                            primaryStmt.id,
                            primaryStmt.total_fatura || summary.invoiceTotal,
                            summary.monthLabel,
                            primaryStmt.credit_cards?.name || "Cartão"
                          );
                        }}
                      >
                        <Plus className="w-4 h-4 mr-1.5" />
                        Registrar Pagamento
                      </Button>
                    )}
                    <div className="bg-white/10 backdrop-blur-sm rounded-xl px-3.5 py-2 border border-white/10 text-center flex flex-col justify-center">
                      <p className="text-white/70 text-[10px] uppercase font-medium">Situação</p>
                      <p className="text-sm font-bold text-white mt-0.5">
                        {summary.invoiceOpenBalance <= 0 ? "Quitada" : `${summary.percentPaid.toFixed(0)}% Pago`}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Progress Bar in Hero */}
                <div className="mt-4 pt-3 border-t border-white/15">
                  <div className="flex justify-between text-[11px] text-white/80 mb-1 font-medium">
                    <span>Progresso de Pagamento da Fatura</span>
                    <span>
                      R$ {formatBRL(summary.totalPaid)} / R$ {formatBRL(summary.invoiceTotal)}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full bg-white rounded-full transition-all duration-500"
                      style={{ width: `${summary.percentPaid}%` }}
                    />
                  </div>
                </div>
              </div>
            </Card>
          </motion.div>

          {/* ── 4. SALDO POR PESSOA (VALORES ATRIBUÍDOS EXATOS) ── */}
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
            <Card className="shadow-card overflow-hidden">
              <CardHeader className="pb-3 border-b border-border/50 bg-muted/20">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <CardTitle className="font-heading text-base md:text-lg flex items-center gap-2">
                      <Users className="w-5 h-5 text-primary" />
                      Saldo por Pessoa na Fatura
                    </CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Valores atribuídos por pessoa a partir dos lançamentos da fatura, valores pagos e o que ainda falta pagar
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-xs font-normal">
                      {summary.monthLabel}
                    </Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/30">
                        <th className="text-left py-2.5 px-4 text-xs font-semibold text-muted-foreground">Pessoa</th>
                        <th className="text-right py-2.5 px-4 text-xs font-semibold text-muted-foreground">Valor Atribuído</th>
                        <th className="text-right py-2.5 px-4 text-xs font-semibold text-muted-foreground">Total Pago</th>
                        <th className="text-right py-2.5 px-4 text-xs font-semibold text-muted-foreground">Falta Pagar (Aberto)</th>
                        <th className="text-center py-2.5 px-4 text-xs font-semibold text-muted-foreground w-28">Status</th>
                        <th className="text-right py-2.5 px-4 text-xs font-semibold text-muted-foreground w-28">Ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* Individual Users List */}
                      {summary.users.length > 0 ? (
                        summary.users.map((u) => {
                          const colors = userColorMap[u.userId] || USER_COLORS[0];
                          const isPaid = u.open <= 0.01;
                          return (
                            <tr key={u.userId} className="border-b border-border/50 last:border-0 hover:bg-muted/20 transition-colors">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-2.5">
                                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold ${colors.bg} ${colors.text} ring-2 ${colors.ring}`}>
                                    {getInitials(u.name)}
                                  </div>
                                  <div>
                                    <p className="font-semibold text-sm leading-tight">{u.name}</p>
                                    <p className="text-[11px] text-muted-foreground">
                                      {u.txCount} lançamento{u.txCount !== 1 ? "s" : ""}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right font-medium">
                                R$ {formatBRL(u.assigned)}
                              </td>
                              <td className="py-3 px-4 text-right text-emerald-600 font-medium">
                                R$ {formatBRL(u.paid)}
                              </td>
                              <td className={`py-3 px-4 text-right font-heading font-bold text-base ${isPaid ? "text-emerald-600" : "text-destructive"}`}>
                                {isPaid ? "R$ 0,00" : `R$ ${formatBRL(u.open)}`}
                              </td>
                              <td className="py-3 px-4 text-center">
                                {isPaid ? (
                                  <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-500/20 font-medium">
                                    ✓ Quitado
                                  </Badge>
                                ) : u.paid > 0 ? (
                                  <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/20 font-medium">
                                    Parcial
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="text-[10px] bg-red-500/10 text-red-600 border-red-500/20 font-medium">
                                    Pendente
                                  </Badge>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right">
                                {!isPaid && summary.statements.length > 0 && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs border-primary/40 text-primary hover:bg-primary/10"
                                    onClick={() => {
                                      const primaryStmt = summary.statements[0];
                                      openPaymentDialog(
                                        primaryStmt.id,
                                        primaryStmt.total_fatura || summary.invoiceTotal,
                                        summary.monthLabel,
                                        primaryStmt.credit_cards?.name || "Cartão",
                                        u.userId,
                                        u.open
                                      );
                                    }}
                                  >
                                    Pagar Parte
                                  </Button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-muted-foreground text-sm">
                            Nenhum lançamento com usuário atribuído nesta fatura.
                          </td>
                        </tr>
                      )}

                      {/* Subtotal of Assigned Users (Exact Match with what was filled by name) */}
                      {summary.users.length > 0 && (
                        <tr className="bg-muted/40 font-semibold border-t-2 border-border/80">
                          <td className="py-2.5 px-4 text-xs font-bold text-foreground uppercase tracking-wide">
                            Subtotal Atribuído (Soma dos Nomes)
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-sm text-primary">
                            R$ {formatBRL(summary.assignedTotal)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-sm text-emerald-600">
                            R$ {formatBRL(summary.usersTotalPaid)}
                          </td>
                          <td className={`py-2.5 px-4 text-right font-bold text-sm ${summary.usersTotalOpen > 0.01 ? "text-destructive" : "text-emerald-600"}`}>
                            R$ {formatBRL(summary.usersTotalOpen)}
                          </td>
                          <td colSpan={2} className="py-2.5 px-4 text-center text-[11px] text-muted-foreground">
                            Soma do que foi preenchido por nome
                          </td>
                        </tr>
                      )}

                      {/* Unassigned row (if any charges exist without assignment) */}
                      {summary.unassignedAmount > 0.01 && (
                        <tr className="bg-amber-500/10 font-semibold border-t border-amber-500/20">
                          <td className="py-2.5 px-4">
                            <div className="flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                              <div>
                                <p className="font-semibold text-xs text-amber-800 uppercase tracking-wide">Sem Atribuição (Pendente de Divisão)</p>
                                <p className="text-[11px] text-amber-700 font-normal">Lançamentos da fatura ainda não atribuídos a ninguém</p>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right text-amber-800 font-bold text-sm">
                            R$ {formatBRL(summary.unassignedAmount)}
                          </td>
                          <td className="py-2.5 px-4 text-right text-muted-foreground text-sm">—</td>
                          <td className="py-2.5 px-4 text-right font-heading font-bold text-sm text-amber-800">
                            R$ {formatBRL(summary.unassignedAmount)}
                          </td>
                          <td className="py-2.5 px-4 text-center">
                            <Badge variant="outline" className="text-[10px] bg-amber-500/20 text-amber-800 border-amber-500/30">
                              Sem dono
                            </Badge>
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs text-amber-800 hover:bg-amber-500/20 font-medium"
                              onClick={() => window.location.href = "/transacoes"}
                            >
                              Ir atribuir
                            </Button>
                          </td>
                        </tr>
                      )}

                      {/* Total Geral da Fatura */}
                      <tr className="bg-muted/80 font-bold border-t-2 border-primary/30 text-foreground">
                        <td className="py-3 px-4 font-heading text-sm">
                          Total Geral da Fatura
                        </td>
                        <td className="py-3 px-4 text-right font-heading text-sm font-bold text-foreground">
                          R$ {formatBRL(summary.invoiceTotal)}
                        </td>
                        <td className="py-3 px-4 text-right font-heading text-sm font-bold text-emerald-600">
                          R$ {formatBRL(summary.totalPaid)}
                        </td>
                        <td className={`py-3 px-4 text-right font-heading font-bold text-base ${summary.invoiceOpenBalance > 0.01 ? "text-destructive" : "text-emerald-600"}`}>
                          R$ {formatBRL(summary.invoiceOpenBalance)}
                        </td>
                        <td colSpan={2} className="py-3 px-4 text-center text-xs text-muted-foreground font-medium">
                          {summary.invoiceOpenBalance <= 0.01 ? "✓ Totalmente Quitado" : "Restam valores a pagar"}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </motion.div>

          {/* ── 5. Pagamentos Registrados ── */}
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}>
            <Card className="shadow-card overflow-hidden">
              <CardHeader className="pb-3 border-b border-border/50 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="font-heading text-base md:text-lg flex items-center gap-2">
                    <FileText className="w-5 h-5 text-primary" />
                    Histórico de Pagamentos — {summary.monthLabel}
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {summary.payments.length} pagamento{summary.payments.length !== 1 ? "s" : ""} registrado{summary.payments.length !== 1 ? "s" : ""}
                  </p>
                </div>
                {summary.statements.length > 0 && (
                  <Button
                    size="sm"
                    onClick={() => {
                      const primaryStmt = summary.statements[0];
                      openPaymentDialog(
                        primaryStmt.id,
                        primaryStmt.total_fatura || summary.invoiceTotal,
                        summary.monthLabel,
                        primaryStmt.credit_cards?.name || "Cartão"
                      );
                    }}
                  >
                    <Plus className="w-4 h-4 mr-1" />
                    Novo Pagamento
                  </Button>
                )}
              </CardHeader>
              <CardContent className="p-0">
                {summary.payments.length > 0 ? (
                  <div className="divide-y divide-border/50">
                    {summary.payments.map((p) => (
                      <div key={p.id} className="p-4 flex items-center gap-3">
                        {editingPaymentId === p.id ? (
                          <div className="flex-1 flex flex-col sm:flex-row gap-2">
                            <Input
                              value={editAmount}
                              onChange={(e) => setEditAmount(e.target.value)}
                              className="h-8 w-32 text-sm"
                              placeholder="Valor"
                              autoFocus
                            />
                            <Input
                              value={editNotes}
                              onChange={(e) => setEditNotes(e.target.value)}
                              className="h-8 flex-1 text-sm"
                              placeholder="Notas (opcional)"
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveEdit();
                                if (e.key === "Escape") setEditingPaymentId(null);
                              }}
                            />
                            <div className="flex gap-1">
                              <Button size="icon" variant="ghost" className="h-8 w-8 text-primary" onClick={handleSaveEdit}>
                                <CheckCircle className="w-4 h-4" />
                              </Button>
                              <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" onClick={() => setEditingPaymentId(null)}>
                                <X className="w-4 h-4" />
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${(p.paid_by_user_id && userColorMap[p.paid_by_user_id] ? userColorMap[p.paid_by_user_id].bg : "bg-emerald-500/15")} ${(p.paid_by_user_id && userColorMap[p.paid_by_user_id] ? userColorMap[p.paid_by_user_id].text : "text-emerald-600")}`}>
                              {p.paid_by_user_id && profileMap[p.paid_by_user_id]
                                ? getInitials(profileMap[p.paid_by_user_id])
                                : <CircleDollarSign className="w-4 h-4" />}
                            </div>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-heading font-bold text-base text-emerald-600">
                                  R$ {formatBRL(Number(p.amount_paid))}
                                </span>
                                {p.paid_by_user_id && profileMap[p.paid_by_user_id] && (
                                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-muted">
                                    Pago por: {profileMap[p.paid_by_user_id]}
                                  </span>
                                )}
                                {p.payment_date && (
                                  <span className="text-xs text-muted-foreground">
                                    em {new Date(p.payment_date + "T00:00:00").toLocaleDateString("pt-BR")}
                                  </span>
                                )}
                              </div>
                              {p.notes && (
                                <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                                  <StickyNote className="w-3 h-3 shrink-0" />
                                  <span>{p.notes}</span>
                                </p>
                              )}
                            </div>

                            <div className="flex gap-1 shrink-0">
                              <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-primary" onClick={() => startEditing(p)}>
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                onClick={() => {
                                  if (confirm("Remover este pagamento registrado?")) {
                                    deletePayment.mutate(p.id);
                                  }
                                }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-8 text-center text-muted-foreground">
                    <Receipt className="w-10 h-10 text-muted-foreground/30 mx-auto mb-2" />
                    <p className="text-sm">Nenhum pagamento registrado ainda para a fatura de {summary.monthLabel}.</p>
                    <p className="text-xs text-muted-foreground/70 mt-1">
                      Clique em "Novo Pagamento" para registrar a liquidação total ou parcial por pessoa.
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          </motion.div>

          {/* ── 6. Simulador de Juros ── */}
          {summary.invoiceOpenBalance > 0 && (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
              <Card className="shadow-card overflow-hidden">
                <CardHeader className="pb-3 border-b border-border/50">
                  <CardTitle className="font-heading text-base md:text-lg flex items-center gap-2">
                    <Calculator className="w-5 h-5 text-amber-600" />
                    Simulador de Juros para Saldo em Aberto
                    {cardInterestRate > 0 && (
                      <Badge variant="outline" className="ml-1 text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/20 font-normal">
                        Taxa do cartão: {cardInterestRate.toFixed(2)}% a.m.
                      </Badge>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">Valor em Aberto (Base)</Label>
                      <div className="h-10 flex items-center px-3 rounded-md border border-border bg-muted/30 text-sm font-heading font-semibold text-destructive">
                        R$ {formatBRL(summary.invoiceOpenBalance)}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        Taxa de Juros Mensal (%)
                        {cardInterestRate > 0 && simRateOverride === "" && (
                          <span className="text-amber-600 ml-1">(automática)</span>
                        )}
                      </Label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        max="99"
                        placeholder={cardInterestRate > 0 ? cardInterestRate.toFixed(2) : "Ex: 14.90"}
                        value={simRateOverride}
                        onChange={(e) => setSimRateOverride(e.target.value)}
                        className="h-10"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        Prazo de Simulação: {simMonths} {simMonths === 1 ? "mês" : "meses"}
                      </Label>
                      <Slider
                        value={[simMonths]}
                        onValueChange={([v]) => setSimMonths(v)}
                        min={1}
                        max={12}
                        step={1}
                        className="mt-3"
                      />
                    </div>
                  </div>

                  {effectiveRate > 0 && simulationData.length > 0 && (
                    <div className="p-3 rounded-lg bg-red-500/5 border border-red-500/15 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-red-500 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs font-medium text-red-700">
                          Se não for quitado, em {simMonths} {simMonths === 1 ? "mês" : "meses"} o saldo atingirá{" "}
                          <span className="font-bold">
                            R$ {formatBRL(simulationData[simulationData.length - 1].endBalance)}
                          </span>
                        </p>
                        <p className="text-[10px] text-red-600/80 mt-0.5">
                          Juros compostos acumulados: R${" "}
                          {formatBRL(simulationData.reduce((sum, r) => sum + r.interest, 0))}
                        </p>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </motion.div>
          )}
        </div>
      ) : (
        <Card className="shadow-card">
          <CardContent className="p-8 text-center text-muted-foreground">
            <FileText className="w-12 h-12 text-muted-foreground/30 mx-auto mb-2" />
            <p className="text-sm font-medium">Nenhuma fatura encontrada com os filtros selecionados.</p>
          </CardContent>
        </Card>
      )}

      {/* ── Payment Registration Dialog ── */}
      <Dialog
        open={paymentDialog.open}
        onOpenChange={(open) => setPaymentDialog((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-heading flex items-center gap-2">
              <CircleDollarSign className="w-5 h-5 text-primary" />
              Registrar Pagamento de Fatura
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmitPayment} className="space-y-4">
            <div className="p-3 rounded-lg bg-muted/40 border">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-xs text-muted-foreground">Fatura / Cartão</p>
                  <p className="font-semibold text-sm text-foreground">
                    {paymentDialog.cardName} · {paymentDialog.monthLabel}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Valor Total</p>
                  <p className="font-semibold text-sm text-foreground">R$ {formatBRL(paymentDialog.totalFatura)}</p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Quem realizou o pagamento? *</Label>
              <Select value={payPaidBy} onValueChange={setPayPaidBy}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione quem pagou" />
                </SelectTrigger>
                <SelectContent>
                  {(profiles ?? []).map((p) => (
                    <SelectItem key={p.user_id} value={p.user_id}>
                      <div className="flex items-center gap-2">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[8px] font-bold ${(userColorMap[p.user_id] || USER_COLORS[0]).bg} ${(userColorMap[p.user_id] || USER_COLORS[0]).text}`}>
                          {getInitials(p.full_name)}
                        </div>
                        {p.full_name}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>Valor Pago (R$) *</Label>
              <Input
                type="text"
                inputMode="decimal"
                placeholder="0,00"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <Label>Data do Pagamento *</Label>
              <Input
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                required
              />
            </div>

            <div className="space-y-2">
              <Label>Observação / Notas (opcional)</Label>
              <Textarea
                placeholder="Ex: Pagamento da parte de Pedro via PIX"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                rows={2}
              />
            </div>

            <Button type="submit" className="w-full" disabled={createPayment.isPending}>
              {createPayment.isPending ? "Registrando..." : "Confirmar Pagamento"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
