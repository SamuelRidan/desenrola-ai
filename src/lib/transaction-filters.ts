export interface FilterableAssignment {
  user_id: string;
  share_amount?: number | string | null;
}

export interface FilterableTransaction {
  id: string;
  description?: string | null;
  alias?: string | null;
  amount?: number | string | null;
  type?: string | null;
  card_holder?: string | null;
  transaction_assignments?: FilterableAssignment[] | null;
}

/**
 * Um lançamento precisa de definição de comprador ("Falta definir quem comprou") quando:
 *  - não é pagamento e tem valor positivo; E
 *  - não possui nenhuma atribuição positiva OU a soma atribuída ainda é menor que o valor total (divisão incompleta).
 */
export function isTransactionMissingBuyer(t: FilterableTransaction): boolean {
  const type = t.type || "purchase";
  const amt = Number(t.amount) || 0;
  if (type === "payment" || amt <= 0) return false;

  const validAssigns = (t.transaction_assignments || []).filter((a) => (Number(a.share_amount) || 0) > 0);
  if (validAssigns.length === 0) return true;

  const assignedSum = validAssigns.reduce((sum, a) => sum + (Number(a.share_amount) || 0), 0);
  return assignedSum < amt - 0.05;
}

export function isTransactionAssignedToUser(t: FilterableTransaction, userId: string): boolean {
  const assigns = t.transaction_assignments || [];
  return assigns.some((a) => a.user_id === userId && (Number(a.share_amount) || 0) > 0);
}

export interface TransactionFilterParams {
  search: string;
  selectedCardHolder: string; // "all" or card_holder string
  selectedAssignedUser: string; // "all" | "unassigned" | user_id
}

export function filterTransactionsList<T extends FilterableTransaction>(
  rawTransactions: T[],
  params: TransactionFilterParams
): T[] {
  let filtered = rawTransactions;

  const q = (params.search || "").trim().toLowerCase();
  if (q) {
    filtered = filtered.filter(
      (t) =>
        (t.description || "").toLowerCase().includes(q) ||
        (t.alias || "").toLowerCase().includes(q)
    );
  }

  if (params.selectedCardHolder !== "all") {
    filtered = filtered.filter((t) => t.card_holder === params.selectedCardHolder);
  }

  if (params.selectedAssignedUser === "unassigned") {
    filtered = filtered.filter((t) => isTransactionMissingBuyer(t));
  } else if (params.selectedAssignedUser !== "all") {
    filtered = filtered.filter((t) => isTransactionAssignedToUser(t, params.selectedAssignedUser));
  }

  return filtered;
}
