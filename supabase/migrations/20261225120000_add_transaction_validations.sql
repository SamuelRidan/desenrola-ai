-- Per-user transaction validation ("É meu" / "Não é meu")
-- Allows each user to validate historical suggestions for their own expenses,
-- while admins can view validations across all users.

CREATE TABLE IF NOT EXISTS public.transaction_validations (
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
  ON public.transaction_validations
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can insert own validations and admins manage all"
  ON public.transaction_validations
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can update own validations and admins manage all"
  ON public.transaction_validations
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Users can delete own validations and admins manage all"
  ON public.transaction_validations
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER update_transaction_validations_updated_at
  BEFORE UPDATE ON public.transaction_validations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
