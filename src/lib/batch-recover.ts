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

/** Normalização alfanumérica para nomes de estabelecimentos (preserva códigos como "37551516S" em "MP *37551516S"). */
export function normalizeMerchantText(text: string): string {
  return (text || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMerchant(desc: string): string {
  const p = parseInstallment(desc || "");
  const base = p ? p.cleanDesc : desc || "";
  const words = normalizeMerchantText(base).split(" ").filter(Boolean);
  while (words.length > 1 && PREFIXES.has(words[0])) words.shift();
  return words.join(" ");
}

export function firstTokenOf(key: string): string {
  const first = (key || "").split(" ")[0] || "";
  return first.length >= 4 ? first : "";
}

/**
 * Verifica se duas chaves normalizadas representam o MESMO estabelecimento em compras parceladas.
 * Aceita igualdade exata ou truncamento no final da linha (ex.: "37551516S RIO DE JANEI" vs "37551516S RIO DE JANE"),
 * mas rejeita lojas distintas que apenas compartilham a 1ª palavra (ex.: "LOJAS AMERICANAS" vs "LOJAS RENNER").
 */
export function isSameInstallmentMerchantKey(keyA: string, keyB: string): boolean {
  if (!keyA || !keyB) return false;
  if (keyA === keyB) return true;
  const shorter = keyA.length <= keyB.length ? keyA : keyB;
  const longer = keyA.length <= keyB.length ? keyB : keyA;
  if (!longer.startsWith(shorter)) return false;
  if (shorter.length < 6) return false;
  const nextChar = longer[shorter.length];
  return nextChar === " " || shorter.length >= 12;
}

/**
 * Extrai o prefixo seguro para busca `.ilike("description", "${prefix}%")` de parcelas anteriores no banco.
 * Ex.: "MP *37551516S PARC 04/10 RIO DE JANEI" → "MP *37551516S"
 *      (antes usava cleanDesc "MP *37551516S RIO DE JANEI", que não batia porque "PARC 03/10" fica no meio).
 */
export function extractInstallmentSearchPattern(description: string): string {
  const raw = (description || "").trim();
  const parcMatch = raw.match(/^(.*?)\s*[-–]?\s*\bPARC(?:ELA)?\.?\s*\d{1,2}\s*(?:\/|DE)\s*\d{1,2}\b/i);
  const endMatch = !parcMatch ? raw.match(/^(.*?)\s*[-–]?\s*\d{1,2}\s*(?:\/|DE)\s*\d{1,2}\s*$/i) : null;
  const rawPrefix = (parcMatch ? parcMatch[1] : endMatch ? endMatch[1] : raw).trim();
  const parts = rawPrefix.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return raw;

  const firstClean = normalizeMerchantText(parts[0]).split(" ")[0] || "";
  if ((PREFIXES.has(firstClean) || parts[0].length < 5) && parts.length >= 2) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0].length >= 5 ? parts[0] : rawPrefix;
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

export interface InstallmentRef {
  current: number;
  total: number;
  amount: number;
}

/**
 * Verifica se um lançamento do histórico é uma parcela ANTERIOR da MESMA compra parcelada.
 *
 * Estabelecimentos com várias compras parceladas (ex.: 2 compras na mesma loja) geravam
 * apelidos trocados porque só o nome/total era comparado. Agora exigimos:
 *  - mesmo número total de parcelas;
 *  - parcela anterior (cand.current < target.current);
 *  - sequência coerente com a distância em meses (ex.: 5/10 hoje → 4/10 há 1 mês, 3/10 há 2 meses);
 *    tolera ±1 de deslocamento (fechamento de fatura) apenas se o valor for idêntico;
 *  - valor da parcela compatível (até R$ 1,00 ou 3%).
 *
 * Retorna a pontuação do match ou `null` quando NÃO é a mesma compra.
 */
export function scoreInstallmentChainMatch(
  target: InstallmentRef,
  cand: InstallmentRef & { distance: number }
): number | null {
  if (cand.distance < 1) return null;
  if (cand.total !== target.total) return null;
  if (cand.current >= target.current) return null;

  const expected = target.current - cand.distance;
  const seqDiff = Math.abs(cand.current - expected);
  const amountDiff = Math.abs(Math.abs(cand.amount) - Math.abs(target.amount));
  const amountTol = Math.max(1, Math.abs(target.amount) * 0.03);

  if (seqDiff === 0) {
    if (amountDiff > amountTol) return null;
  } else if (seqDiff === 1) {
    if (amountDiff >= 0.05) return null;
  } else {
    return null;
  }

  let score = 200;
  if (seqDiff === 0) score += 60;
  if (amountDiff < 0.05) score += 80;
  else score += Math.round(40 * (1 - amountDiff / amountTol));
  return score;
}

/** Dois lançamentos do histórico pertencem à mesma cadeia de parcelas? */
function sameChain(
  a: { parsed: { current: number; total: number } | null; amount: number; distance: number },
  b: { parsed: { current: number; total: number } | null; amount: number; distance: number }
): boolean {
  if (!a.parsed || !b.parsed) return false;
  if (a.parsed.total !== b.parsed.total) return false;
  if (a.distance === b.distance) return false; // mesmo mês = outra compra
  if (Math.abs(a.amount - b.amount) >= 0.05) return false;
  return a.parsed.current - b.parsed.current === b.distance - a.distance;
}

export interface SingleInstallmentCandidate {
  id: string;
  description: string;
  alias: string | null;
  amount: number;
  distance: number;
  transaction_assignments?: RawAssignment[] | null;
}

export interface ScoredSingleCandidate<T extends SingleInstallmentCandidate> {
  candidate: T;
  score: number | null;
  parsed: { current: number; total: number; cleanDesc: string } | null;
  amountDiff: number;
}

/**
 * Seleciona a melhor parcela anterior da MESMA compra para o modal individual ("Recuperar Histórico").
 * Garante que estabelecimentos com o mesmo prefixo (ex.: "MP *37551516S PARC ...") nunca misturem
 * apelidos de compras diferentes.
 */
export function pickBestSingleInstallmentCandidate<T extends SingleInstallmentCandidate>(
  target: { id: string; description: string; amount: number },
  candidates: T[]
): { best: T | null; alias: string | null; bestScore: number | null; scored: ScoredSingleCandidate<T>[] } {
  const parsed = parseInstallment(target.description || "");
  if (!parsed || parsed.current <= 1) {
    return { best: null, alias: null, bestScore: null, scored: [] };
  }
  const targetMerchant = normalizeMerchant(target.description || "");
  const txAmount = Math.abs(Number(target.amount) || 0);

  const scored: ScoredSingleCandidate<T>[] = candidates
    .filter((c) => c.id !== target.id)
    .map((c) => {
      const cParsed = parseInstallment(c.description || "");
      const cAmount = Math.abs(Number(c.amount) || 0);
      const amountDiff = Math.abs(cAmount - txAmount);
      const cMerchant = normalizeMerchant(c.description || "");

      if (!cParsed || !isSameInstallmentMerchantKey(targetMerchant, cMerchant)) {
        return { candidate: c, score: null, parsed: cParsed, amountDiff };
      }

      let score = scoreInstallmentChainMatch(
        { current: parsed.current, total: parsed.total, amount: txAmount },
        { current: cParsed.current, total: cParsed.total, amount: cAmount, distance: c.distance }
      );
      if (score !== null) {
        if (cMerchant === targetMerchant) score += 30;
        if (c.transaction_assignments && c.transaction_assignments.length > 0) score += 20;
        if (c.alias) score += 10;
        score += (6 - Math.min(c.distance, 5)) * 3;
      }
      return { candidate: c, score, parsed: cParsed, amountDiff };
    });

  const valid = scored.filter((s): s is ScoredSingleCandidate<T> & { score: number } => s.score !== null);
  valid.sort((a, b) => b.score - a.score);

  const top = valid[0];
  if (!top) {
    return { best: null, alias: null, bestScore: null, scored };
  }

  let alias = top.candidate.alias || null;
  if (!alias && top.parsed) {
    const topRef = {
      parsed: { current: top.parsed.current, total: top.parsed.total },
      amount: Math.abs(Number(top.candidate.amount) || 0),
      distance: top.candidate.distance,
    };
    const fromChain = valid
      .filter((s) => {
        if (!s.candidate.alias || !s.parsed) return false;
        return sameChain(topRef, {
          parsed: { current: s.parsed.current, total: s.parsed.total },
          amount: Math.abs(Number(s.candidate.amount) || 0),
          distance: s.candidate.distance,
        });
      })
      .sort((a, b) => a.candidate.distance - b.candidate.distance);
    if (fromChain[0]) alias = fromChain[0].candidate.alias;
  }

  return { best: top.candidate, alias, bestScore: top.score, scored };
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

  // ── Pré-cálculo: casamento 1-para-1 entre parcelas atuais e parcelas anteriores ──
  // Evita que duas compras parceladas da mesma loja "puxem" o mesmo lançamento do histórico
  // (e, portanto, o mesmo apelido).
  type ChainPair = { txId: string; h: IndexedHistoryTx; score: number };
  const chainCandidates = new Map<string, ChainPair[]>();
  const allPairs: ChainPair[] = [];

  for (const t of actionable) {
    const p = parseInstallment(t.description || "");
    if (!p || p.current <= 1) continue;
    const amount = Math.round(Number(t.amount) * 100) / 100;
    const key = normalizeMerchant(t.description || "");
    const token = firstTokenOf(key);
    const pool = [...(byMerchant.get(key) || []), ...(token ? byToken.get(token) || [] : [])];
    const seen = new Set<string>();
    const list: ChainPair[] = [];
    const holderFirst = t.card_holder ? normalizeText(t.card_holder).split(" ")[0] || "" : "";
    const curAliasNorm = (t.alias || "").trim().toLowerCase();
    for (const h of pool) {
      if (seen.has(h.id) || h.id === t.id || !h.parsed) continue;
      seen.add(h.id);
      if (!isSameInstallmentMerchantKey(key, h.merchantKey)) continue;
      const base = scoreInstallmentChainMatch(
        { current: p.current, total: p.total, amount },
        { current: h.parsed.current, total: h.parsed.total, amount: h.amount, distance: h.distance }
      );
      if (base === null) continue;
      let score = base;
      if (h.merchantKey === key) score += 30;
      if (h.assigns.length > 0) score += 20;
      if (h.alias) score += 10;
      if (curAliasNorm && h.alias && h.alias.trim().toLowerCase() === curAliasNorm) score += 60;
      if (holderFirst && h.cardHolder) {
        const hHolderFirst = normalizeText(h.cardHolder).split(" ")[0] || "";
        if (hHolderFirst) score += hHolderFirst === holderFirst ? 35 : -35;
      }
      score += (lookbackMonths + 1 - h.distance) * 3;
      const pair = { txId: t.id, h, score };
      list.push(pair);
      allPairs.push(pair);
    }
    chainCandidates.set(t.id, list);
  }

  allPairs.sort((a, b) => b.score - a.score);
  const chainBest = new Map<string, ChainPair>();
  const claimedHistory = new Set<string>();
  for (const pair of allPairs) {
    if (chainBest.has(pair.txId) || claimedHistory.has(pair.h.id)) continue;
    chainBest.set(pair.txId, pair);
    claimedHistory.add(pair.h.id);
  }
  // Também reservar os demais meses da mesma cadeia para quem a "ganhou"
  const chainOwner = new Map<string, string>(); // historyId -> txId
  for (const [txId, pair] of chainBest) {
    chainOwner.set(pair.h.id, txId);
    for (const c of chainCandidates.get(txId) || []) {
      if (sameChain(c.h, pair.h) && !chainOwner.has(c.h.id)) chainOwner.set(c.h.id, txId);
    }
  }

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

    // 1) Parcela anterior da MESMA compra (casamento 1-para-1)
    if (p && p.current > 1) {
      const match = chainBest.get(t.id);
      if (match) {
        best = match.h;
        source = "installment";
        confidence = match.score >= 360 ? 95 : match.score >= 320 ? 85 : 70;
        if (best.alias) {
          aliasFrom = best;
        } else {
          // Apelido de outro mês, desde que seja comprovadamente a mesma cadeia de parcelas
          const sameChainWithAlias = (chainCandidates.get(t.id) || [])
            .map((c) => c.h)
            .filter((h) => !!h.alias && chainOwner.get(h.id) === t.id && sameChain(h, match.h))
            .sort((a, b) => a.distance - b.distance);
          aliasFrom = sameChainWithAlias[0] || null;
        }
      }
    }

    // 2) Mesmo estabelecimento
    //    Para parcelas, NUNCA herdamos apelido por estabelecimento (outra compra na mesma loja
    //    teria o apelido errado). Só usamos o padrão de quem costuma comprar ali, com confiança baixa.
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
        confidence = Math.min(confidence, p ? 55 : 92);
      }

      // Apelido por estabelecimento só para compras à vista e vindo de compras à vista
      aliasFrom = p ? null : pool.find((h) => !!h.alias && !h.parsed) || null;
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
