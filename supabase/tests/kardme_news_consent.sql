BEGIN;

INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
VALUES
  ('00000000-0000-0000-0000-000000000001', ' NEWS@example.invalid ', now(), '{"kardme_news_consent":"kardme-news-v1"}'),
  ('00000000-0000-0000-0000-000000000002', 'pending@example.invalid', NULL, '{"kardme_news_consent":"kardme-news-v1"}'),
  ('00000000-0000-0000-0000-000000000003', 'legacy@example.invalid', now(), '{}');

INSERT INTO public.profiles (id) SELECT id FROM auth.users;
INSERT INTO public.leads (id, user_id, email, marketing_opt_in)
VALUES
  ('00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000011', ' NEWS@example.invalid ', true),
  ('00000000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-000000000012', 'news@example.invalid', false);

INSERT INTO public.email_broadcasts (id, user_id)
VALUES ('00000000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-000000000011');

DO $$
DECLARE
  sender uuid := '00000000-0000-0000-0000-000000000011';
  account uuid := '00000000-0000-0000-0000-000000000001';
  campaign uuid := '00000000-0000-0000-0000-000000000031';
  address text := 'news@example.invalid';
  eligibility record;
BEGIN
  IF (SELECT count(*) FROM public.kardme_news_recipients()) <> 1 THEN
    RAISE EXCEPTION 'Only the confirmed account that opted in at signup should be selected';
  END IF;
  UPDATE auth.users SET raw_user_meta_data = '{"kardme_news_consent":"kardme-news-v1"}'
    WHERE email = 'legacy@example.invalid';
  IF (SELECT count(*) FROM public.kardme_news_consent_events) <> 2 THEN
    RAISE EXCEPTION 'Editing metadata must not grant consent';
  END IF;

  SELECT * INTO eligibility FROM public.kardme_broadcast_recipient(sender, campaign, address, true, NULL, account);
  IF eligibility.crm_allowed IS DISTINCT FROM true OR eligibility.platform_allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'The authorized account and CRM contact should pass independently';
  END IF;

  IF EXISTS (SELECT 1 FROM public.kardme_broadcast_recipient(sender, campaign, address, true, NULL, account)) THEN
    RAISE EXCEPTION 'The same campaign and address must not be claimed twice';
  END IF;
  DELETE FROM public.kardme_broadcast_claims WHERE broadcast_id = campaign;

  IF EXISTS (
    SELECT 1 FROM public.kardme_broadcast_recipient(
      sender, campaign, address, true, '00000000-0000-0000-0000-000000000022', NULL
    )
  ) THEN
    RAISE EXCEPTION 'A foreign CRM lead must not be used';
  END IF;

  INSERT INTO public.email_unsubscribes (user_id, email)
  VALUES (sender, ' NEWS@example.invalid ');
  IF EXISTS (SELECT 1 FROM public.kardme_broadcast_recipient(sender, campaign, address, true, NULL, account)) THEN
    RAISE EXCEPTION 'An unsubscribe must block both sources';
  END IF;
  DELETE FROM public.email_unsubscribes WHERE user_id = sender;

  INSERT INTO public.email_broadcast_recipients (broadcast_id, email, status)
  VALUES (campaign, 'NEWS@example.invalid', 'sent');
  IF EXISTS (SELECT 1 FROM public.kardme_broadcast_recipient(sender, campaign, address, true, NULL, account)) THEN
    RAISE EXCEPTION 'A recorded send must not be repeated in the same campaign';
  END IF;
  DELETE FROM public.email_broadcast_recipients WHERE broadcast_id = campaign;

  INSERT INTO public.kardme_news_consent_events (user_id, email, opted_in, source, version)
  VALUES (account, address, false, 'dashboard', 'kardme-news-v1');
  IF EXISTS (SELECT 1 FROM public.kardme_news_recipients()) OR
     EXISTS (SELECT 1 FROM public.kardme_broadcast_recipient(sender, campaign, address, true, NULL, account)) THEN
    RAISE EXCEPTION 'A dashboard revocation must also block the overlapping CRM recipient';
  END IF;

  INSERT INTO public.kardme_news_consent_events (user_id, email, opted_in, source, version)
  VALUES (account, address, true, 'dashboard', 'kardme-news-v1');
  UPDATE auth.users SET email = 'changed@example.invalid' WHERE id = account;
  IF EXISTS (SELECT 1 FROM public.kardme_news_recipients()) THEN
    RAISE EXCEPTION 'An opt-in for the old address must not follow an email change';
  END IF;

  IF has_table_privilege('authenticated', 'public.kardme_news_consent_events', 'SELECT')
     OR has_table_privilege('authenticated', 'public.kardme_news_consent_events', 'INSERT')
     OR has_function_privilege('authenticated', 'public.kardme_news_recipients(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Ordinary sessions must not query or write platform audience data directly';
  END IF;
END;
$$;

ROLLBACK;
