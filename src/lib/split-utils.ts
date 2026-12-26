/**
 * Utilities for splitting transaction amounts in exact integer cents
 * and parsing/formatting Brazilian currency inputs (pt-BR).
 */

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(Math.abs(amount) * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function formatCentsToInput(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  return (safe / 100).toFixed(2).replace(".", ",");
}

export function formatAmountToInput(amount: number): string {
  return formatCentsToInput(toCents(amount));
}

/**
 * Sanitizes raw text typed by user on mobile/desktop decimal keypad,
 * allowing digits and a single decimal separator (comma or dot).
 */
export function sanitizeCurrencyTyping(raw: string): string {
  const cleaned = raw.replace(/[^\d.,]/g, "");
  if (!cleaned) return "";

  // Find the last comma or dot as decimal separator if any
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  const sepIndex = Math.max(lastComma, lastDot);

  if (sepIndex === -1) {
    return cleaned;
  }

  const intPart = cleaned.slice(0, sepIndex).replace(/[.,]/g, "");
  const decPart = cleaned
    .slice(sepIndex + 1)
    .replace(/[.,]/g, "")
    .slice(0, 2);

  return `${intPart || "0"},${decPart}`;
}

/**
 * Parses a pt-BR or standard decimal input string (e.g. "42,50", "42.5", "1.234,56") into integer cents.
 */
export function parseInputToCents(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  const hasComma = trimmed.includes(",");
  const hasDot = trimmed.includes(".");

  let normalized = trimmed;
  if (hasComma && hasDot) {
    // Determine which one is the final decimal separator
    if (trimmed.lastIndexOf(",") > trimmed.lastIndexOf(".")) {
      normalized = trimmed.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = trimmed.replace(/,/g, "");
    }
  } else if (hasComma) {
    normalized = trimmed.replace(",", ".");
  }

  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

/**
 * Splits `totalCents` evenly among `userIds` in exact integer cents
 * so the sum of all shares ALWAYS equals `totalCents` (no R$ 0,01 missing/excess).
 */
export function splitCentsEvenly(
  totalCents: number,
  userIds: string[]
): Record<string, number> {
  const result: Record<string, number> = {};
  if (userIds.length === 0) return result;

  const safeTotal = Math.max(0, Math.round(totalCents));
  const count = userIds.length;
  const base = Math.floor(safeTotal / count);
  const remainder = safeTotal - base * count;

  userIds.forEach((uid, idx) => {
    result[uid] = base + (idx < remainder ? 1 : 0);
  });

  return result;
}

/**
 * Splits `totalAmount` evenly and returns formatted pt-BR input strings ("33,34", "33,33", ...).
 */
export function splitAmountEvenlyFormatted(
  totalAmount: number,
  userIds: string[]
): Record<string, string> {
  const centsMap = splitCentsEvenly(toCents(totalAmount), userIds);
  const formatted: Record<string, string> = {};
  userIds.forEach((uid) => {
    formatted[uid] = formatCentsToInput(centsMap[uid] ?? 0);
  });
  return formatted;
}

/**
 * Rebalances unlocked users automatically when a user manually edits one share.
 * Locked users keep their exact current values; unlocked selected users split the remaining cents evenly.
 */
export function rebalanceAfterManualEdit(params: {
  totalCents: number;
  selectedUsers: string[];
  currentAmounts: Record<string, string>;
  editedUserId: string;
  newRawValue: string;
  lockedUsers: Set<string>;
}): {
  nextAmounts: Record<string, string>;
  nextLocked: Set<string>;
} {
  const {
    totalCents,
    selectedUsers,
    currentAmounts,
    editedUserId,
    newRawValue,
    lockedUsers,
  } = params;

  const sanitized = sanitizeCurrencyTyping(newRawValue);
  const nextLocked = new Set(lockedUsers);
  nextLocked.add(editedUserId);

  const nextAmounts: Record<string, string> = {
    ...currentAmounts,
    [editedUserId]: sanitized,
  };

  const unlockedUsers = selectedUsers.filter((uid) => !nextLocked.has(uid));
  if (unlockedUsers.length > 0) {
    let lockedSumCents = 0;
    selectedUsers.forEach((uid) => {
      if (nextLocked.has(uid)) {
        lockedSumCents += parseInputToCents(nextAmounts[uid]);
      }
    });

    const remainingCents = Math.max(0, totalCents - lockedSumCents);
    const unlockedShares = splitCentsEvenly(remainingCents, unlockedUsers);
    unlockedUsers.forEach((uid) => {
      nextAmounts[uid] = formatCentsToInput(unlockedShares[uid] ?? 0);
    });
  }

  return { nextAmounts, nextLocked };
}

/**
 * Distributes any remaining difference (positive or negative) across selected users
 * so the total matches `totalCents` in 1 tap.
 */
export function distributeDifferenceFormatted(params: {
  totalCents: number;
  selectedUsers: string[];
  currentAmounts: Record<string, string>;
}): Record<string, string> {
  const { totalCents, selectedUsers, currentAmounts } = params;
  if (selectedUsers.length === 0) return {};

  const currentCents = selectedUsers.map((uid) =>
    parseInputToCents(currentAmounts[uid])
  );
  const sum = currentCents.reduce((acc, c) => acc + c, 0);
  const diff = totalCents - sum;

  if (diff === 0) return { ...currentAmounts };

  // If distributing diff evenly keeps everyone >= 0, apply per-user delta; otherwise fall back to even split
  const count = selectedUsers.length;
  const sign = diff > 0 ? 1 : -1;
  const absDiff = Math.abs(diff);
  const baseDelta = Math.floor(absDiff / count);
  const remDelta = absDiff - baseDelta * count;

  const adjusted = currentCents.map(
    (c, idx) => c + sign * (baseDelta + (idx < remDelta ? 1 : 0))
  );

  if (adjusted.some((c) => c < 0)) {
    const even = splitCentsEvenly(totalCents, selectedUsers);
    const fallback: Record<string, string> = {};
    selectedUsers.forEach((uid) => {
      fallback[uid] = formatCentsToInput(even[uid] ?? 0);
    });
    return fallback;
  }

  const next: Record<string, string> = {};
  selectedUsers.forEach((uid, idx) => {
    next[uid] = formatCentsToInput(adjusted[idx]);
  });
  return next;
}
