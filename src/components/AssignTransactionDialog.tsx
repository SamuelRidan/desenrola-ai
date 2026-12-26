import { useState, useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  Users,
  User,
  Scissors,
  Check,
  AlertTriangle,
  UserX,
  Lock,
  Unlock,
  Wand2,
  Loader2,
} from "lucide-react";
import { useProfiles, USER_COLORS } from "@/hooks/useProfiles";
import UserAvatar from "@/components/UserAvatar";
import {
  distributeDifferenceFormatted,
  formatAmountToInput,
  formatCentsToInput,
  fromCents,
  parseInputToCents,
  rebalanceAfterManualEdit,
  splitAmountEvenlyFormatted,
  splitCentsEvenly,
  toCents,
} from "@/lib/split-utils";

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 768);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  return isMobile;
}

interface Assignment {
  id?: string;
  user_id: string;
  share_amount: number;
}

export type AssignMode = "single" | "split";

export interface AssignableTransaction {
  id: string;
  amount: number;
  description: string;
  initialMode?: AssignMode;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transaction: AssignableTransaction | null;
}

export default function AssignTransactionDialog({
  open,
  onOpenChange,
  transaction,
}: Props) {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<AssignMode>("single");
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [lockedUsers, setLockedUsers] = useState<Set<string>>(new Set());

  const { profiles, userColorMap } = useProfiles(open);

  const totalCents = useMemo(
    () => (transaction ? toCents(transaction.amount) : 0),
    [transaction]
  );
  const targetAmount = useMemo(() => fromCents(totalCents), [totalCents]);

  const { data: existingAssignments, isFetching: isLoadingExisting } = useQuery({
    queryKey: ["assignments", transaction?.id],
    queryFn: async () => {
      if (!transaction) return [];
      const { data } = await supabase
        .from("transaction_assignments")
        .select("id, user_id, share_amount")
        .eq("transaction_id", transaction.id);
      return (data ?? []) as Assignment[];
    },
    enabled: !!transaction && open,
  });

  // Set initial mode immediately on open based on caller button ("Quem comprou" vs "Dividir")
  useEffect(() => {
    if (!open || !transaction) return;
    setMode(transaction.initialMode ?? "single");
    setLockedUsers(new Set());
  }, [open, transaction]);

  // Hydrate existing assignments when loaded
  useEffect(() => {
    if (!open || !transaction) return;

    if (existingAssignments && existingAssignments.length > 0) {
      const users = existingAssignments.map((a) => a.user_id);
      const amts: Record<string, string> = {};
      existingAssignments.forEach((a) => {
        amts[a.user_id] = formatAmountToInput(Number(a.share_amount));
      });
      setSelectedUsers(users);
      setAmounts(amts);
      setLockedUsers(new Set());

      // If transaction is already split between 2+ people, show split mode automatically
      if (existingAssignments.length > 1) {
        setMode("split");
      } else if (transaction.initialMode) {
        setMode(transaction.initialMode);
      }
    } else {
      setSelectedUsers([]);
      setAmounts({});
      setLockedUsers(new Set());
    }
  }, [existingAssignments, open, transaction]);

  const switchMode = (nextMode: AssignMode) => {
    setMode(nextMode);
    setLockedUsers(new Set());

    if (nextMode === "single" && selectedUsers.length > 1) {
      const firstUser = selectedUsers[0];
      setSelectedUsers([firstUser]);
      setAmounts({ [firstUser]: formatCentsToInput(totalCents) });
    } else if (nextMode === "split" && selectedUsers.length === 1) {
      const onlyUser = selectedUsers[0];
      setAmounts({ [onlyUser]: formatCentsToInput(totalCents) });
    }
  };

  const assignToSingle = (userId: string) => {
    if (!transaction) return;
    setSelectedUsers([userId]);
    setAmounts({ [userId]: formatCentsToInput(totalCents) });
    setLockedUsers(new Set());
  };

  const clearAll = () => {
    setSelectedUsers([]);
    setAmounts({});
    setLockedUsers(new Set());
  };

  const toggleSplitUser = (userId: string) => {
    if (!transaction) return;

    const isRemoving = selectedUsers.includes(userId);
    const nextUsers = isRemoving
      ? selectedUsers.filter((u) => u !== userId)
      : [...selectedUsers, userId];

    if (nextUsers.length === 0) {
      setSelectedUsers([]);
      setAmounts({});
      setLockedUsers(new Set());
      return;
    }

    // Keep valid locks for remaining users if there is still at least one unlocked user to absorb remainder
    const nextLocked = new Set(
      Array.from(lockedUsers).filter((uid) => nextUsers.includes(uid))
    );
    const unlockedUsers = nextUsers.filter((uid) => !nextLocked.has(uid));

    let lockedSum = 0;
    nextUsers.forEach((uid) => {
      if (nextLocked.has(uid)) {
        lockedSum += parseInputToCents(amounts[uid]);
      }
    });

    if (nextLocked.size > 0 && unlockedUsers.length > 0 && lockedSum <= totalCents) {
      const remaining = totalCents - lockedSum;
      const unlockedShares = splitCentsEvenly(remaining, unlockedUsers);
      const nextAmounts: Record<string, string> = {};
      nextUsers.forEach((uid) => {
        nextAmounts[uid] = nextLocked.has(uid)
          ? amounts[uid] || "0,00"
          : formatCentsToInput(unlockedShares[uid] ?? 0);
      });
      setSelectedUsers(nextUsers);
      setAmounts(nextAmounts);
      setLockedUsers(nextLocked);
      return;
    }

    // Default: split total evenly in exact integer cents across all selected participants
    setSelectedUsers(nextUsers);
    setAmounts(splitAmountEvenlyFormatted(targetAmount, nextUsers));
    setLockedUsers(new Set());
  };

  const selectAllForSplit = () => {
    if (!transaction || profiles.length === 0) return;
    const allIds = profiles.map((p) => p.user_id);
    setSelectedUsers(allIds);
    setAmounts(splitAmountEvenlyFormatted(targetAmount, allIds));
    setLockedUsers(new Set());
  };

  const splitEvenly = () => {
    if (!transaction || selectedUsers.length === 0) return;
    setAmounts(splitAmountEvenlyFormatted(targetAmount, selectedUsers));
    setLockedUsers(new Set());
  };

  const handleAmountChange = (userId: string, rawValue: string) => {
    if (!transaction) return;
    const { nextAmounts, nextLocked } = rebalanceAfterManualEdit({
      totalCents,
      selectedUsers,
      currentAmounts: amounts,
      editedUserId: userId,
      newRawValue: rawValue,
      lockedUsers,
    });
    setAmounts(nextAmounts);
    setLockedUsers(nextLocked);
  };

  const handleAmountBlur = (userId: string) => {
    setAmounts((prev) => {
      const cents = parseInputToCents(prev[userId]);
      return {
        ...prev,
        [userId]: formatCentsToInput(cents),
      };
    });
  };

  const toggleUserLock = (userId: string) => {
    setLockedUsers((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) {
        next.delete(userId);
      } else {
        next.add(userId);
      }
      return next;
    });
  };

  const autoFixDifference = () => {
    if (selectedUsers.length === 0) return;
    setAmounts((prev) =>
      distributeDifferenceFormatted({
        totalCents,
        selectedUsers,
        currentAmounts: prev,
      })
    );
    setLockedUsers(new Set());
  };

  const assignedCents = useMemo(() => {
    return selectedUsers.reduce(
      (sum, uid) => sum + parseInputToCents(amounts[uid]),
      0
    );
  }, [selectedUsers, amounts]);

  const diffCents = totalCents - assignedCents;
  const isBalanced = selectedUsers.length === 0 || diffCents === 0;
  const percentAssigned =
    totalCents > 0 ? Math.min(100, (assignedCents / totalCents) * 100) : 0;

  const canSave =
    !isLoadingExisting && (selectedUsers.length === 0 || diffCents === 0);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!transaction) return;
      if (selectedUsers.length > 0 && diffCents !== 0) {
        throw new Error("O total dividido precisa bater com o valor da compra.");
      }

      const { error: deleteError } = await supabase
        .from("transaction_assignments")
        .delete()
        .eq("transaction_id", transaction.id);
      if (deleteError) throw deleteError;

      if (selectedUsers.length === 0) return;

      const rows = selectedUsers
        .map((uid) => ({
          transaction_id: transaction.id,
          user_id: uid,
          share_amount: fromCents(parseInputToCents(amounts[uid])),
        }))
        .filter((row) => row.share_amount > 0);

      if (rows.length === 0) return;

      const { error } = await supabase
        .from("transaction_assignments")
        .insert(rows);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["assignments"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["my-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["monthly-expenses"] });
      queryClient.invalidateQueries({ queryKey: ["expense-split"] });
      toast.success(
        selectedUsers.length > 1
          ? `Compra dividida entre ${selectedUsers.length} pessoas!`
          : selectedUsers.length === 1
          ? "Comprador salvo com sucesso!"
          : "Atribuição removida!"
      );
      onOpenChange(false);
    },
    onError: () => toast.error("Erro ao salvar divisão da compra"),
  });

  if (!transaction) return null;

  const allProfilesSelected =
    profiles.length > 0 && selectedUsers.length === profiles.length;

  const headerSummaryAndTabs = (
    <div className="space-y-3">
      {/* Compact Transaction Summary */}
      <div className="rounded-xl bg-muted/50 border border-border px-3.5 py-2.5 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] uppercase tracking-wider font-medium text-muted-foreground">
            Compra selecionada
          </p>
          <p className="text-sm font-semibold text-foreground truncate">
            {transaction.description}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-[11px] text-muted-foreground">Valor total</p>
          <p className="text-lg md:text-xl font-heading font-bold text-primary whitespace-nowrap">
            R$ {targetAmount.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
          </p>
        </div>
      </div>

      {/* Segmented Mode Tabs */}
      <div
        role="tablist"
        aria-label="Modo de atribuição da compra"
        className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-muted border border-border/60"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "single"}
          onClick={() => switchMode("single")}
          className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all touch-manipulation ${
            mode === "single"
              ? "bg-background text-primary shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <User className="w-4 h-4 shrink-0" />
          <span>Uma pessoa</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "split"}
          onClick={() => switchMode("split")}
          className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all touch-manipulation ${
            mode === "split"
              ? "bg-background text-primary shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Scissors className="w-4 h-4 shrink-0" />
          <span>Dividir compra</span>
          {selectedUsers.length > 1 && (
            <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] bg-primary/15 text-primary font-bold">
              {selectedUsers.length}
            </span>
          )}
        </button>
      </div>
    </div>
  );

  const scrollableBody =
    mode === "single" ? (
      <div className="space-y-2 py-1" data-vaul-no-drag>
        <p className="text-xs text-muted-foreground px-0.5">
          Toque em quem fez esta compra sozinho(a):
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {profiles.map((p) => {
            const colors = userColorMap[p.user_id] || USER_COLORS[0];
            const isSelected =
              selectedUsers.length === 1 &&
              selectedUsers[0] === p.user_id &&
              diffCents === 0;
            const displayName = p.full_name || "Usuário";

            return (
              <button
                type="button"
                key={p.user_id}
                onClick={() => assignToSingle(p.user_id)}
                className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all active:scale-[0.99] touch-manipulation ${
                  isSelected
                    ? `${colors.bg} ${colors.border} ring-2 ${colors.ring} shadow-sm`
                    : "border-border bg-card hover:border-primary/30 hover:bg-muted/40"
                }`}
              >
                <UserAvatar
                  name={displayName}
                  avatarUrl={p.avatar_url}
                  colorScheme={colors}
                  size="md"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate text-foreground">
                    {displayName}
                  </p>
                  <p
                    className={`text-xs ${
                      isSelected
                        ? `${colors.text} font-semibold`
                        : "text-muted-foreground"
                    }`}
                  >
                    {isSelected
                      ? `100% · R$ ${targetAmount.toLocaleString("pt-BR", {
                          minimumFractionDigits: 2,
                        })}`
                      : "Atribuir valor total"}
                  </p>
                </div>
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                    isSelected
                      ? "bg-primary border-primary text-primary-foreground"
                      : "border-muted-foreground/30 bg-background"
                  }`}
                >
                  {isSelected && <Check className="w-3.5 h-3.5" />}
                </span>
              </button>
            );
          })}

          {/* Clear / Ninguém option */}
          <button
            type="button"
            onClick={clearAll}
            className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all active:scale-[0.99] touch-manipulation ${
              selectedUsers.length === 0
                ? "bg-zinc-500/10 border-zinc-400 ring-2 ring-zinc-400/30"
                : "border-dashed border-border hover:bg-muted/40"
            }`}
          >
            <span className="w-9 h-9 rounded-full bg-zinc-500/15 text-zinc-600 flex items-center justify-center shrink-0">
              <UserX className="w-4 h-4" />
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">
                Deixar sem comprador
              </p>
              <p className="text-xs text-muted-foreground">
                Limpar atribuição atual
              </p>
            </div>
            {selectedUsers.length === 0 && (
              <span className="w-6 h-6 rounded-full bg-zinc-600 text-white flex items-center justify-center shrink-0">
                <Check className="w-3.5 h-3.5" />
              </span>
            )}
          </button>
        </div>
      </div>
    ) : (
      <div className="space-y-2.5 py-1" data-vaul-no-drag>
        {/* Split Toolbar */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground font-medium">
            {selectedUsers.length === 0
              ? "Toque nas pessoas que vão dividir:"
              : `${selectedUsers.length} ${
                  selectedUsers.length === 1
                    ? "pessoa selecionada"
                    : "pessoas dividindo"
                }`}
          </span>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={allProfilesSelected ? clearAll : selectAllForSplit}
              className="h-8 px-2.5 text-xs"
            >
              {allProfilesSelected ? "Limpar" : "Todos"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={splitEvenly}
              disabled={selectedUsers.length < 2}
              className="h-8 px-2.5 text-xs"
            >
              <Scissors className="w-3.5 h-3.5 mr-1 text-primary" />
              Dividir igual
            </Button>
          </div>
        </div>

        {/* People rows — entire row toggles selection */}
        <div className="space-y-2">
          {profiles.map((p) => {
            const checked = selectedUsers.includes(p.user_id);
            const isLocked = lockedUsers.has(p.user_id);
            const colors = userColorMap[p.user_id] || USER_COLORS[0];
            const displayName = p.full_name || "Usuário";
            const shareCents = checked ? parseInputToCents(amounts[p.user_id]) : 0;
            const sharePct =
              checked && totalCents > 0
                ? Math.round((shareCents / totalCents) * 100)
                : 0;

            return (
              <div
                key={p.user_id}
                onClick={() => toggleSplitUser(p.user_id)}
                role="checkbox"
                aria-checked={checked}
                aria-label={`Dividir com ${displayName}`}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    toggleSplitUser(p.user_id);
                  }
                }}
                className={`flex items-center gap-2.5 p-2.5 sm:p-3 rounded-xl border cursor-pointer select-none transition-all touch-manipulation ${
                  checked
                    ? `${colors.bg} ${colors.border} shadow-sm`
                    : "border-border bg-card hover:border-primary/30 hover:bg-muted/30"
                }`}
              >
                {/* Explicit Checkbox indicator */}
                <span
                  className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border transition-colors ${
                    checked
                      ? "bg-primary border-primary text-primary-foreground"
                      : "border-muted-foreground/40 bg-background"
                  }`}
                >
                  {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                </span>

                <UserAvatar
                  name={displayName}
                  avatarUrl={p.avatar_url}
                  colorScheme={colors}
                  size="md"
                  className={checked ? `ring-2 ${colors.ring}` : ""}
                />

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate text-foreground">
                    {displayName}
                  </p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {checked
                      ? `${sharePct}% da compra${isLocked ? " · valor fixado" : ""}`
                      : "Toque para incluir"}
                  </p>
                </div>

                {checked && (
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    {selectedUsers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => toggleUserLock(p.user_id)}
                        title={
                          isLocked
                            ? "Valor fixado manualmente (toque para liberar ajuste automático)"
                            : "Ajuste automático ativo"
                        }
                        aria-label={
                          isLocked
                            ? `Liberar valor de ${displayName}`
                            : `Fixar valor de ${displayName}`
                        }
                        className={`p-1.5 rounded-lg transition-colors ${
                          isLocked
                            ? "text-primary bg-background/80 shadow-sm"
                            : "text-muted-foreground/50 hover:text-muted-foreground"
                        }`}
                      >
                        {isLocked ? (
                          <Lock className="w-3.5 h-3.5" />
                        ) : (
                          <Unlock className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}

                    <div className="relative flex items-center">
                      <span className="absolute left-2.5 text-xs font-medium text-muted-foreground pointer-events-none">
                        R$
                      </span>
                      <Input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Valor de ${displayName}`}
                        placeholder="0,00"
                        value={amounts[p.user_id] ?? ""}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) =>
                          handleAmountChange(p.user_id, e.target.value)
                        }
                        onBlur={() => handleAmountBlur(p.user_id)}
                        className="w-28 pl-8 pr-2.5 h-10 text-right font-heading font-bold text-base md:text-sm bg-background border-border shadow-sm"
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );

  const stickyFooter = (
    <div className="space-y-3 pt-3 border-t border-border bg-background">
      {/* Live balance feedback in split mode (or whenever amounts don't match) */}
      {(mode === "split" || !isBalanced) && selectedUsers.length > 0 && (
        <div className="space-y-1.5">
          <div className="h-1.5 rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                isBalanced
                  ? "bg-emerald-500"
                  : assignedCents > totalCents
                  ? "bg-destructive"
                  : "bg-amber-500"
              }`}
              style={{ width: `${percentAssigned}%` }}
            />
          </div>

          <div
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs sm:text-sm border ${
              isBalanced
                ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-300"
                : assignedCents > totalCents
                ? "bg-destructive/10 border-destructive/25 text-destructive"
                : "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-300"
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {isBalanced ? (
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span className="font-semibold truncate">
                R${" "}
                {fromCents(assignedCents).toLocaleString("pt-BR", {
                  minimumFractionDigits: 2,
                })}
                <span className="opacity-75 font-normal">
                  {" "}
                  de R${" "}
                  {targetAmount.toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </span>
            </div>

            {isBalanced ? (
              <span className="font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                100% dividido
              </span>
            ) : (
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-heading font-bold">
                  {diffCents > 0 ? "Faltam" : "Passou"} R${" "}
                  {fromCents(Math.abs(diffCents)).toLocaleString("pt-BR", {
                    minimumFractionDigits: 2,
                  })}
                </span>
                <button
                  type="button"
                  onClick={autoFixDifference}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-background border border-border text-foreground font-semibold text-xs shadow-sm hover:bg-muted active:scale-95 transition-all"
                >
                  <Wand2 className="w-3 h-3 text-primary" />
                  Ajustar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Primary Footer Buttons */}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
          className="flex-1 h-11 md:h-10 font-medium"
        >
          Cancelar
        </Button>
        <Button
          type="button"
          onClick={() => saveMutation.mutate()}
          disabled={!canSave || saveMutation.isPending}
          className="flex-[1.4] h-11 md:h-10 font-semibold"
        >
          {saveMutation.isPending ? (
            <>
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
              Salvando...
            </>
          ) : !isBalanced ? (
            "Ajuste o valor para salvar"
          ) : selectedUsers.length > 1 ? (
            `Salvar divisão (${selectedUsers.length})`
          ) : selectedUsers.length === 1 ? (
            "Salvar comprador"
          ) : (
            "Salvar sem comprador"
          )}
        </Button>
      </div>
    </div>
  );

  // Mobile: Bottom Sheet (Drawer) with safe-area & non-conflicting scroll
  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false}>
        <DrawerContent className="max-h-[90dvh] flex flex-col">
          <DrawerHeader className="text-left pb-2 pt-3 px-4 shrink-0">
            <DrawerTitle className="font-heading flex items-center gap-2 text-base">
              {mode === "split" ? (
                <Scissors className="w-5 h-5 text-primary" />
              ) : (
                <Users className="w-5 h-5 text-primary" />
              )}
              {mode === "split" ? "Dividir compra" : "Quem fez esta compra?"}
            </DrawerTitle>
          </DrawerHeader>

          <div className="px-4 pb-2 shrink-0">{headerSummaryAndTabs}</div>

          <div
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-1"
            data-vaul-no-drag
          >
            {scrollableBody}
          </div>

          <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom,0px))] shrink-0">
            {stickyFooter}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  // Desktop: Dialog with sticky header & footer
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-6 pt-6 pb-3 shrink-0">
          <DialogTitle className="font-heading flex items-center gap-2">
            {mode === "split" ? (
              <Scissors className="w-5 h-5 text-primary" />
            ) : (
              <Users className="w-5 h-5 text-primary" />
            )}
            {mode === "split" ? "Dividir compra" : "Quem fez esta compra?"}
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-3 shrink-0">{headerSummaryAndTabs}</div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-1">
          {scrollableBody}
        </div>

        <div className="px-6 pb-6 pt-1 shrink-0">{stickyFooter}</div>
      </DialogContent>
    </Dialog>
  );
}
