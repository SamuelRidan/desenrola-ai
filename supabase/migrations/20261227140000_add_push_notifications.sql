-- Web Push Notifications & In-App Notification Log
-- Supports PWA push subscriptions per user device, auto-managed VAPID keys (service_role only),
-- and admin-dispatched notifications (fill reminders, invoice due-date alerts, custom notices).

-- 1. Auto-managed VAPID keypair storage (accessible ONLY to service_role / Edge Function)
CREATE TABLE IF NOT EXISTS public.push_vapid_config (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key TEXT NOT NULL,
  private_jwk JSONB NOT NULL,
  subject TEXT NOT NULL DEFAULT 'mailto:admin@desenrola.app',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.push_vapid_config ENABLE ROW LEVEL SECURITY;
-- Intentionally no SELECT/INSERT/UPDATE policies for anon/authenticated:
-- private_jwk is strictly accessible only by service_role in Edge Functions.

-- Safe helper so authenticated clients can read ONLY the public VAPID key if already generated
CREATE OR REPLACE FUNCTION public.get_vapid_public_key()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public_key FROM public.push_vapid_config WHERE id = 1 LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_vapid_public_key() TO authenticated;

-- 2. User Device Push Subscriptions
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions(user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users view own subscriptions and admins view all" ON public.push_subscriptions;
CREATE POLICY "Users view own subscriptions and admins view all"
  ON public.push_subscriptions
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Users insert own subscriptions" ON public.push_subscriptions;
CREATE POLICY "Users insert own subscriptions"
  ON public.push_subscriptions
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own subscriptions" ON public.push_subscriptions;
CREATE POLICY "Users update own subscriptions"
  ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own subscriptions and admins clean up" ON public.push_subscriptions;
CREATE POLICY "Users delete own subscriptions and admins clean up"
  ON public.push_subscriptions
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS update_push_subscriptions_updated_at ON public.push_subscriptions;
CREATE TRIGGER update_push_subscriptions_updated_at
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Dispatched Notifications Log (also powers Realtime in-app alerts & history)
CREATE TABLE IF NOT EXISTS public.app_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('fill_reminder', 'due_date', 'custom')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '/#/transacoes',
  due_date DATE,
  statement_id UUID REFERENCES public.statements(id) ON DELETE SET NULL,
  target_user_ids UUID[],
  sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  push_sent_count INT NOT NULL DEFAULT 0,
  push_failed_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_notifications_created_at ON public.app_notifications(created_at DESC);

ALTER TABLE public.app_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users view notifications targeted to them or all, admins view all" ON public.app_notifications;
CREATE POLICY "Users view notifications targeted to them or all, admins view all"
  ON public.app_notifications
  FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR target_user_ids IS NULL
    OR auth.uid() = ANY(target_user_ids)
  );

DROP POLICY IF EXISTS "Admins insert notifications" ON public.app_notifications;
CREATE POLICY "Admins insert notifications"
  ON public.app_notifications
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Admins update notifications" ON public.app_notifications;
CREATE POLICY "Admins update notifications"
  ON public.app_notifications
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Admins delete notifications" ON public.app_notifications;
CREATE POLICY "Admins delete notifications"
  ON public.app_notifications
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'app_notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.app_notifications;
    END IF;
  END IF;
END $$;
