BEGIN;

CREATE TABLE public.kardme_news_consent_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email <> '' AND email = lower(btrim(email))),
  opted_in boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('signup', 'dashboard')),
  version text NOT NULL CHECK (version = 'kardme-news-v1'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX kardme_news_consent_latest
  ON public.kardme_news_consent_events (user_id, id DESC);

ALTER TABLE public.kardme_news_consent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kardme_news_consent_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.kardme_news_consent_events_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.kardme_news_consent_events TO service_role;
GRANT USAGE ON SEQUENCE public.kardme_news_consent_events_id_seq TO service_role;

CREATE FUNCTION public.record_kardme_news_signup()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.raw_user_meta_data->>'kardme_news_consent' = 'kardme-news-v1'
     AND nullif(btrim(NEW.email), '') IS NOT NULL THEN
    INSERT INTO public.kardme_news_consent_events (user_id, email, opted_in, source, version)
    VALUES (NEW.id, lower(btrim(NEW.email)), true, 'signup', 'kardme-news-v1');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_kardme_news_signup() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER record_kardme_news_signup
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.record_kardme_news_signup();

CREATE FUNCTION public.kardme_news_recipients(account_id uuid DEFAULT NULL)
RETURNS TABLE (user_id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.id, latest.email
  FROM auth.users u
  JOIN public.profiles p ON p.id = u.id
  CROSS JOIN LATERAL (
    SELECT e.email, e.opted_in
    FROM public.kardme_news_consent_events e
    WHERE e.user_id = u.id
    ORDER BY e.id DESC
    LIMIT 1
  ) latest
  WHERE (account_id IS NULL OR u.id = account_id)
    AND latest.opted_in
    AND latest.email = lower(btrim(u.email))
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND p.disabled IS NOT TRUE
    AND latest.email ~ '^[^@[:space:][:cntrl:]<>,;]+@[^@[:space:][:cntrl:]<>,;]+\.[^@[:space:][:cntrl:]<>,;]+$';
$$;

REVOKE ALL ON FUNCTION public.kardme_news_recipients(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kardme_news_recipients(uuid) TO service_role;

CREATE TABLE public.kardme_broadcast_claims (
  broadcast_id uuid NOT NULL REFERENCES public.email_broadcasts(id) ON DELETE CASCADE,
  email text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (broadcast_id, email)
);
ALTER TABLE public.kardme_broadcast_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kardme_broadcast_claims FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON public.kardme_broadcast_claims TO service_role;

CREATE FUNCTION public.kardme_broadcast_recipient(
  sender_id uuid, campaign_id uuid, recipient_email text, crm_requested boolean,
  crm_lead_id uuid, platform_user_id uuid
)
RETURNS TABLE (crm_allowed boolean, platform_allowed boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH eligible AS (
    SELECT
      crm_requested
        AND EXISTS (
          SELECT 1 FROM public.leads l WHERE l.user_id = sender_id
            AND lower(btrim(l.email)) = recipient_email
            AND (crm_lead_id IS NULL OR l.id = crm_lead_id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.leads l WHERE l.user_id = sender_id
            AND lower(btrim(l.email)) = recipient_email
            AND l.marketing_opt_in IS DISTINCT FROM true
        ) AS crm_allowed,
      platform_user_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.kardme_news_recipients(platform_user_id) n
        WHERE n.user_id = platform_user_id AND n.email = recipient_email
      ) AS platform_allowed
    WHERE EXISTS (
        SELECT 1 FROM public.email_broadcasts b WHERE b.id = campaign_id AND b.user_id = sender_id
      )
      AND recipient_email ~ '^[^@[:space:][:cntrl:]<>,;]+@[^@[:space:][:cntrl:]<>,;]+\.[^@[:space:][:cntrl:]<>,;]+$'
      AND NOT EXISTS (
        SELECT 1 FROM public.email_unsubscribes s
        WHERE s.user_id = sender_id AND lower(btrim(s.email)) = recipient_email
      )
      AND NOT EXISTS (
        SELECT 1 FROM auth.users u
        CROSS JOIN LATERAL (
          SELECT e.email, e.opted_in FROM public.kardme_news_consent_events e
          WHERE e.user_id = u.id ORDER BY e.id DESC LIMIT 1
        ) latest
        WHERE lower(btrim(u.email)) = recipient_email AND latest.email = recipient_email
          AND NOT latest.opted_in
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.email_broadcast_recipients r
        WHERE r.broadcast_id = campaign_id AND r.status = 'sent'
          AND lower(btrim(r.email)) = recipient_email
      )
  ), claimed AS (
    INSERT INTO public.kardme_broadcast_claims (broadcast_id, email)
    SELECT campaign_id, recipient_email FROM eligible
    WHERE eligible.crm_allowed OR eligible.platform_allowed
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT eligible.crm_allowed, eligible.platform_allowed
  FROM eligible CROSS JOIN claimed;
$$;

REVOKE ALL ON FUNCTION public.kardme_broadcast_recipient(uuid, uuid, text, boolean, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kardme_broadcast_recipient(uuid, uuid, text, boolean, uuid, uuid)
  TO service_role;

COMMIT;
