import { parseInstallment } from "@/components/InstallmentModal";
import type { TransactionValidation, ValidationStatus } from "@/lib/transaction-validations";

export type SuggestionSource = "installment" | "merchant" | "holder";
export type ValidationDecision = ValidationStatus | "pending";
export type OverallValidation = "confirmed" | "rejected" | "partial" | "pending";

export interface RawAssignment {
  user_id: string;
  share_amount: number;
}

export interface StatementTransactionRow {
  id: string;
  description: string;
  alias: string | null;
  amount: number;
  type?: string | null;
  card_holder?: string | null;
  statement_id: string;
  transaction_assignments?: RawAssignment[] | null;
}

export interface HistoryTransactionInput extends StatementTransactionRow {
  distance: number; // 0 = fatura atual, 1 = mês anterior, ...
}

export interface SuggestedUserShare {
  userId: string;
  share: number;
  alreadyAssigned: boolean;
  validationStatus: ValidationDecision;
}

export interface BatchSuggestion {
  txId: string;
  description: string;
  amount: number;
  cardHolder: string | null;
  currentAlias: string | null;
  existingAssigns: { userId: string; share: number }[];
  isFullyAssigned: boolean;
  suggestedAlias: string | null;
  users: SuggestedUserShare[];
  rejections: { userId: string; notes?: string | null }[];
  source: SuggestionSource | null;
  confidence: number;
  originLabel: string;
  myValidation: ValidationDecision;
  myShare: number;
  overallValidation: OverallValidation;
}

export interface BuildSuggestionsInput {
  currentTransactions: StatementTransactionRow[];
  historyTransactions: HistoryTransactionInput[];
  statementLabels: Record<string, string>;
  validations: TransactionValidation[];
  profileMap: Record<string, string>;
  currentUserId: string;
  isAdmin: boolean;
  lookbackMonths?: number;
}

export interface BuildSuggestionsOutput {
  suggestions: BatchSuggestion[];
  notFound: BatchSuggestion[];
}

interface IndexedHistoryTx {
  id: string;
  description: string;
  alias: string | null;
  amount: number;
  cardHolder: string | null;
  statementId: string;
  distance: number;
  merchantKey: string;
  firstToken: string;
  parsed: { current: number; total: number } | null;
  assigns: { user_id: string; share_amount: number }[];
}

const PREFIXES = new Set(["MP", "PAG", "IFD", "PGTO", "INT", "EC", "PG"]);

export function normalizeText(text: string): string {
  return (text || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMerchant(desc: string): string {
  const p = parseInstallment(desc || "");
  const base = p ? p.cleanDesc : desc || "";
  const words = normalizeText(base).split(" ").filter(Boolean);
  while (words.length > 1 && PREFIXES.has(words[0])) words.shift();
  return words.join(" ");
}

export function firstTokenOf(key: string): string {
  return key.split(" ").find((w) => w.length >= 4) || "";
}

/** Escala as cotas do histórico para o valor atual, ajustando o arredondamento na última cota. */
export function scaleShares(
  assigns: { user_id: string; share_amount: number }[],
  total: number
): { userId: string; share: number }[] {
  if (assigns.length === 0) return [];
  const prevTotal = assigns.reduce((s, a) => s + Number(a.share_amount || 0), 0);
  const result: { userId: string; share: number }[] = [];
  let acc = 0;

  assigns.forEach((a, idx) => {
    let share: number;
    if (idx === assigns.length - 1) {
      share = Math.round((total - acc) * 100) / 100;
    } else {
      const ratio = prevTotal > 0 ? Number(a.share_amount || 0) / prevTotal : 1 / assigns.length;
      share = Math.round(total * ratio * 100) / 100;
      acc += share;
    }
    result.push({ userId: a.user_id, share });
  });

  return result;
}

/**
 * Fallback: tenta associar o nome do titular/dependente no cartão (`card_holder`)
 * a um único perfil pelo primeiro nome ou tokens completos quando não há histórico suficiente.
 */
export function matchCardHolderToProfile(
  cardHolder: string | null | undefined,
  profileMap: Record<string, string>
): string | null {
  if (!cardHolder) return null;
  const holderTokens = normalizeText(cardHolder).split(" ").filter((w) => w.length >= 3);
  if (holderTokens.length === 0) return null;
  const holderFirst = holderTokens[0];
  const holderSet = new Set(holderTokens);

  const profileEntries = Object.entries(profileMap).map(([userId, fullName]) => ({
    userId,
    tokens: normalizeText(fullName).split(" ").filter((w) => w.length >= 3),
  }));

  // 1. Match exato pelo primeiro nome se for único entre todos os perfis
  const firstMatches = profileEntries.filter((p) => p.tokens[0] === holderFirst);
  if (firstMatches.length === 1) {
    return firstMatches[0].userId;
  }

  // 2. Se houver empate no primeiro nome, exige 2+ tokens em comum únicos
  if (firstMatches.length > 1) {
    const multiMatches = firstMatches.filter((p) => p.tokens.filter((t) => holderSet.has(t)).length >= 2);
    if (multiMatches.length === 1) {
      return multiMatches[0].userId;
    }
  }

  return null;
}

export function buildBatchSuggestions(input: BuildSuggestionsInput): BuildSuggestionsOutput {
  const {
    currentTransactions,
    historyTransactions,
    statementLabels,
    validations,
    profileMap,
    currentUserId,
    isAdmin,
    lookbackMonths = 6,
  } = input;

  // Mapa de validações por txId -> userId -> validation
  const validationMap = new Map<string, Record<string, TransactionValidation>>();
  for (const v of validations) {
    let record = validationMap.get(v.transaction_id);
    if (!record) {
      record = {};
      validationMap.set(v.transaction_id, record);
    }
    record[v.user_id] = v;
  }

  // Indexar histórico (apenas compras/juros positivos)
  const history: IndexedHistoryTx[] = historyTransactions
    .filter((t) => (t.type || "purchase") !== "payment" && Number(t.amount) > 0)
    .map((t) => {
      const merchantKey = normalizeMerchant(t.description);
      const p = parseInstallment(t.description || "");
      return {
        id: t.id,
        description: t.description || "",
        alias: t.alias || null,
        amount: Number(t.amount),
        cardHolder: t.card_holder || null,
        statementId: t.statement_id,
        distance: t.distance,
        merchantKey,
        firstToken: firstTokenOf(merchantKey),
        parsed: p ? { current: p.current, total: p.total } : null,
        assigns: (t.transaction_assignments || [])
          .filter((a) => Number(a.share_amount) > 0)
          .map((a) => ({ user_id: a.user_id, share_amount: Number(a.share_amount) })),
      };
    });

  const byMerchant = new Map<string, IndexedHistoryTx[]>();
  const byToken = new Map<string, IndexedHistoryTx[]>();
  const holderStats = new Map<string, Map<string, number>>();

  for (const h of history) {
    if (h.assigns.length === 0 && !h.alias) continue;
    if (h.merchantKey) {
      const list = byMerchant.get(h.merchantKey) || [];
      list.push(h);
      byMerchant.set(h.merchantKey, list);
    }
    if (h.firstToken) {
      const list = byToken.get(h.firstToken) || [];
      list.push(h);
      byToken.set(h.firstToken, list);
    }
    if (h.cardHolder && h.assigns.length === 1) {
      const holder = h.cardHolder.toUpperCase();
      let stats = holderStats.get(holder);
      if (!stats) {
        stats = new Map<string, number>();
        holderStats.set(holder, stats);
      }
      const uid = h.assigns[0].user_id;
      stats.set(uid, (stats.get(uid) || 0) + 1);
    }
  }

  const actionable = currentTransactions.filter(
    (t) => (t.type || "purchase") !== "payment" && Number(t.amount) > 0
  );

  const suggestions: BatchSuggestion[] = [];
  const notFound: BatchSuggestion[] = [];

  for (const t of actionable) {
    const amount = Math.round(Number(t.amount) * 100) / 100;
    const existingAssigns = (t.transaction_assignments || [])
      .filter((a) => Number(a.share_amount) > 0)
      .map((a) => ({ userId: a.user_id, share: Math.round(Number(a.share_amount) * 100) / 100 }));
    const assignedSum = existingAssigns.reduce((sum, a) => sum + a.share, 0);
    const isFullyAssigned = assignedSum >= amount - 0.05;
    const existingUserIds = new Set(existingAssigns.map((a) => a.userId));
    const txValidations = validationMap.get(t.id) || {};
    const hasAnyValidation = Object.keys(txValidations).length > 0;

    // Se já está 100% atribuída, com apelido e sem histórico de validação para auditar, não entra na lista
    if (isFullyAssigned && !!t.alias && !hasAnyValidation) {
      continue;
    }

    const key = normalizeMerchant(t.description || "");
    const token = firstTokenOf(key);
    const p = parseInstallment(t.description || "");

    let best: IndexedHistoryTx | null = null;
    let source: SuggestionSource | null = null;
    let confidence = 0;
    let aliasFrom: IndexedHistoryTx | null = null;

    // 1) Parcela anterior
    if (p && p.current > 1) {
      const pool = [...(byMerchant.get(key) || []), ...(token ? byToken.get(token) || [] : [])];
      const seen = new Set<string>();
      let bestScore = 0;
      const validPool: IndexedHistoryTx[] = [];

      for (const h of pool) {
        if (seen.has(h.id) || h.id === t.id || h.distance < 1 || !h.parsed || h.parsed.total !== p.total) {
          continue;
        }
        seen.add(h.id);
        validPool.push(h);

        const diff = Math.abs(h.amount - amount);
        let score = 100;
        if (diff < 0.05) score += 80;
        else if (diff < 1) score += 60;
        else if (diff < 5) score += 20;
        if (h.parsed.current === p.current - h.distance) score += 50;
        if (h.merchantKey === key) score += 30;
        if (h.assigns.length > 0) score += 20;
        if (h.alias) score += 10;
        score += (lookbackMonths + 1 - h.distance) * 3;

        if (score > bestScore) {
          bestScore = score;
          best = h;
        }
      }

      if (best) {
        source = "installment";
        confidence = bestScore >= 250 ? 95 : bestScore >= 200 ? 85 : bestScore >= 160 ? 70 : 55;
        validPool.sort((a, b) => a.distance - b.distance);
        aliasFrom = best.alias ? best : validPool.find((h) => !!h.alias) || best;
      }
    }

    // 2) Mesmo estabelecimento
    if (!best) {
      const exact = (byMerchant.get(key) || []).filter((h) => h.id !== t.id);
      const pool =
        exact.length > 0
          ? exact
          : (token ? byToken.get(token) || [] : []).filter(
              (h) => h.id !== t.id && Math.abs(h.amount - amount) <= Math.max(1, amount * 0.1)
            );
      pool.sort((a, b) => a.distance - b.distance);

      const withAssign = pool.filter((h) => h.assigns.length > 0);
      if (withAssign.length > 0) {
        const patterns = new Map<string, { weight: number; count: number; sample: IndexedHistoryTx }>();
        for (const h of withAssign) {
          const pat = h.assigns.map((a) => a.user_id).sort().join("|");
          const w = lookbackMonths + 2 - h.distance;
          const cur = patterns.get(pat);
          if (!cur) patterns.set(pat, { weight: w, count: 1, sample: h });
          else {
            cur.weight += w;
            cur.count += 1;
            if (h.distance < cur.sample.distance) cur.sample = h;
          }
        }
        const ranked = Array.from(patterns.values()).sort((a, b) => b.weight - a.weight);
        const top = ranked[0];
        const ratio = top.count / withAssign.length;
        best = top.sample;
        source = "merchant";
        confidence = Math.round(
          (exact.length > 0 ? 50 : 35) + 35 * ratio + (top.count >= 3 ? 10 : top.count >= 2 ? 5 : 0)
        );
        confidence = Math.min(confidence, 92);
      }

      aliasFrom = pool.find((h) => !!h.alias) || null;
    }

    let rawSuggestedUsers: { userId: string; share: number }[] = [];
    let originLabel = "";

    if (best && best.assigns.length > 0) {
      rawSuggestedUsers = scaleShares(best.assigns, amount);
      originLabel = statementLabels[best.statementId] || "";
    } else if (t.card_holder) {
      const holderUpper = String(t.card_holder).toUpperCase();
      const stats = holderStats.get(holderUpper);
      if (stats) {
        const total = Array.from(stats.values()).reduce((s, v) => s + v, 0);
        const [topUser, topCount] = Array.from(stats.entries()).sort((a, b) => b[1] - a[1])[0];
        const ratio = topCount / total;
        if (total >= 2 || ratio === 1) {
          rawSuggestedUsers = [{ userId: topUser, share: amount }];
          source = "holder";
          confidence = Math.min(80, Math.round(25 + 55 * ratio));
          originLabel = `${topCount} de ${total} lançamentos de ${t.card_holder}`;
        }
      }

      // Fallback pelo nome do titular no cartão
      if (rawSuggestedUsers.length === 0) {
        const matchedUid = matchCardHolderToProfile(t.card_holder, profileMap);
        if (matchedUid) {
          rawSuggestedUsers = [{ userId: matchedUid, share: amount }];
          source = "holder";
          confidence = 58;
          originLabel = `Titular no cartão: ${t.card_holder}`;
        }
      }
    }

    const suggestedAlias = !t.alias && aliasFrom?.alias ? aliasFrom.alias : null;

    // Monta lista de usuários sugeridos preservando atribuições já existentes
    // Se já está 100% atribuída, usa os usuários atribuídos para exibir status/apelido
    const baseUsers: { userId: string; share: number }[] = isFullyAssigned
      ? existingAssigns
      : rawSuggestedUsers.length > 0
      ? rawSuggestedUsers.map((su) => {
          const existing = existingAssigns.find((ea) => ea.userId === su.userId);
          return existing ? { userId: su.userId, share: existing.share } : su;
        })
      : existingAssigns;

    const users: SuggestedUserShare[] = baseUsers.map((u) => {
      const alreadyAssigned = existingUserIds.has(u.userId);
      const val = txValidations[u.userId];
      const validationStatus: ValidationDecision = val
        ? val.status
        : alreadyAssigned
        ? "confirmed"
        : "pending";
      return {
        userId: u.userId,
        share: u.share,
        alreadyAssigned,
        validationStatus,
      };
    });

    const rejections: { userId: string; notes?: string | null }[] = Object.values(txValidations)
      .filter((v) => v.status === "rejected")
      .map((v) => ({ userId: v.user_id, notes: v.notes }));

    // Overall validation status (useful for Admin view)
    let overallValidation: OverallValidation = "pending";
    if (rejections.length > 0 && users.every((u) => u.validationStatus === "rejected")) {
      overallValidation = "rejected";
    } else if (rejections.length > 0) {
      overallValidation = "rejected"; // qualquer recusa destaca para revisão do admin
    } else if (users.length > 0 && users.every((u) => u.validationStatus === "confirmed")) {
      overallValidation = "confirmed";
    } else if (users.some((u) => u.validationStatus === "confirmed")) {
      overallValidation = "partial";
    }

    const myValRecord = txValidations[currentUserId];
    const mySuggested = users.find((u) => u.userId === currentUserId);
    const myValidation: ValidationDecision = myValRecord
      ? myValRecord.status
      : existingUserIds.has(currentUserId)
      ? "confirmed"
      : "pending";
    const myShare = mySuggested ? mySuggested.share : amount;

    const suggestion: BatchSuggestion = {
      txId: t.id,
      description: t.description || "",
      amount,
      cardHolder: t.card_holder || null,
      currentAlias: t.alias || null,
      existingAssigns,
      isFullyAssigned,
      suggestedAlias,
      users,
      rejections,
      source: users.length > 0 ? source : suggestedAlias ? source ?? "merchant" : null,
      confidence: users.length > 0 ? confidence : suggestedAlias ? Math.min(confidence || 60, 90) : 0,
      originLabel,
      myValidation,
      myShare,
      overallValidation,
    };

    if (isAdmin) {
      const hasSuggestion = rawSuggestedUsers.length > 0 || !!suggestedAlias;
      if (hasSuggestion || hasAnyValidation) {
        suggestions.push(suggestion);
      } else if (!isFullyAssigned) {
        notFound.push(suggestion);
      }
    } else {
      // Usuário comum: vê apenas o que diz respeito a ele para validar "se é ou não"
      const involvesMeByHistory = rawSuggestedUsers.some((u) => u.userId === currentUserId);
      const alreadyMine = existingUserIds.has(currentUserId);
      const validatedByMe = Boolean(myValRecord);

      // Se já foi 100% atribuída a outro(s) usuário(s) sem envolver este usuário, não exibir para edição
      if (isFullyAssigned && !alreadyMine) {
        continue;
      }

      if (involvesMeByHistory || validatedByMe || (alreadyMine && !!suggestedAlias)) {
        suggestions.push(suggestion);
      } else if (!isFullyAssigned && rawSuggestedUsers.length === 0) {
        // Sem histórico: vai para a seção colapsada caso o usuário queira reivindicar ("É meu")
        notFound.push(suggestion);
      }
    }
  }

  suggestions.sort((a, b) => b.confidence - a.confidence || b.amount - a.amount);
  return { suggestions, notFound };
}
