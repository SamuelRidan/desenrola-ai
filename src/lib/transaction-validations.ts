import { supabase } from "@/integrations/supabase/client";

export type ValidationStatus = "confirmed" | "rejected";

export interface TransactionValidation {
  id?: string;
  transaction_id: string;
  user_id: string;
  status: ValidationStatus;
  notes?: string | null;
  validated_at: string;
}

export const TRANSACTION_VALIDATIONS_SQL = `CREATE TABLE IF NOT EXISTS public.transaction_validations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE CASCADE NOT NULL,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'rejected')),
  notes TEXT,
  validated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, user_id)
);

ALTER TABLE public.transaction_validations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own validations and admins view all"
  ON public.transaction_validations FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can insert own validations and admins manage all"
  ON public.transaction_validations FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can update own validations and admins manage all"
  ON public.transaction_validations FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can delete own validations and admins manage all"
  ON public.transaction_validations FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER update_transaction_validations_updated_at
  BEFORE UPDATE ON public.transaction_validations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();`;

const LOCAL_STORAGE_KEY = "desenrola_tx_validations_v1";

function isMissingTableError(err: { code?: string; message?: string; status?: number } | null): boolean {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "PGRST205" || err.status === 404) return true;
  return /Could not find the table|relation .* does not exist|404/i.test(err.message || "");
}

function readLocalValidations(): TransactionValidation[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalValidations(rows: TransactionValidation[]) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Busca validações das transações informadas.
 * A RLS do Supabase garante que usuários comuns vejam apenas as próprias validações
 * e o ADMIN veja as de todos. Se a tabela ainda não existir no banco remoto,
 * faz fallback local sem quebrar a interface.
 */
export async function fetchValidationsForTransactions(
  txIds: string[]
): Promise<{ rows: TransactionValidation[]; tableMissing: boolean }> {
  if (txIds.length === 0) return { rows: [], tableMissing: false };

  const collected: TransactionValidation[] = [];
  const chunkSize = 150;

  for (let i = 0; i < txIds.length; i += chunkSize) {
    const chunk = txIds.slice(i, i + chunkSize);
    const { data, error } = await supabase
      .from("transaction_validations")
      .select("id, transaction_id, user_id, status, notes, validated_at")
      .in("transaction_id", chunk);

    if (error) {
      if (isMissingTableError(error)) {
        const idSet = new Set(txIds);
        return {
          rows: readLocalValidations().filter((r) => idSet.has(r.transaction_id)),
          tableMissing: true,
        };
      }
      throw error;
    }

    for (const row of data ?? []) {
      if (row.status === "confirmed" || row.status === "rejected") {
        collected.push({
          id: row.id,
          transaction_id: row.transaction_id,
          user_id: row.user_id,
          status: row.status,
          notes: row.notes,
          validated_at: row.validated_at,
        });
      }
    }
  }

  return { rows: collected, tableMissing: false };
}

/**
 * Salva ou remove decisões de validação ('confirmed', 'rejected' ou null para limpar).
 */
export async function saveUserValidations(
  entries: { transaction_id: string; user_id: string; status: ValidationStatus | null; notes?: string | null }[]
): Promise<{ tableMissing: boolean }> {
  if (entries.length === 0) return { tableMissing: false };

  const now = new Date().toISOString();
  const toUpsert = entries
    .filter((e): e is { transaction_id: string; user_id: string; status: ValidationStatus; notes?: string | null } => e.status !== null)
    .map((e) => ({
      transaction_id: e.transaction_id,
      user_id: e.user_id,
      status: e.status,
      notes: e.notes ?? null,
      validated_at: now,
    }));

  const toDelete = entries.filter((e) => e.status === null);

  if (toUpsert.length > 0) {
    const { error } = await supabase
      .from("transaction_validations")
      .upsert(toUpsert, { onConflict: "transaction_id,user_id" });

    if (error) {
      if (isMissingTableError(error)) {
        saveValidationsLocally(entries, now);
        return { tableMissing: true };
      }
      throw error;
    }
  }

  if (toDelete.length > 0) {
    // Group deletions by user_id
    const byUser = new Map<string, string[]>();
    for (const item of toDelete) {
      const list = byUser.get(item.user_id) || [];
      list.push(item.transaction_id);
      byUser.set(item.user_id, list);
    }

    for (const [uid, txIds] of byUser) {
      const { error } = await supabase
        .from("transaction_validations")
        .delete()
        .eq("user_id", uid)
        .in("transaction_id", txIds);

      if (error) {
        if (isMissingTableError(error)) {
          saveValidationsLocally(entries, now);
          return { tableMissing: true };
        }
        throw error;
      }
    }
  }

  return { tableMissing: false };
}

function saveValidationsLocally(
  entries: { transaction_id: string; user_id: string; status: ValidationStatus | null; notes?: string | null }[],
  now: string
) {
  const existing = readLocalValidations();
  const keyOf = (txId: string, uid: string) => `${txId}|${uid}`;
  const map = new Map<string, TransactionValidation>();
  for (const row of existing) {
    map.set(keyOf(row.transaction_id, row.user_id), row);
  }
  for (const e of entries) {
    const k = keyOf(e.transaction_id, e.user_id);
    if (e.status === null) {
      map.delete(k);
    } else {
      map.set(k, {
        transaction_id: e.transaction_id,
        user_id: e.user_id,
        status: e.status,
        notes: e.notes ?? null,
        validated_at: now,
      });
    }
  }
  writeLocalValidations(Array.from(map.values()));
}
