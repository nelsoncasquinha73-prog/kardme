\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema storage;
create table storage.buckets(id text primary key, name text, public boolean not null);
create table storage.objects(bucket_id text);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert on storage.objects to anon, authenticated;
create policy legacy_storage on storage.objects for all to anon, authenticated using (true) with check (true);
create table public.lead_magnets(id uuid primary key, user_id uuid, file_url text, is_active boolean);
create table public.leads(id uuid primary key, user_id uuid, email text, email_confirmed_at timestamptz, marketing_opt_in boolean default false);
grant select on public.lead_magnets, public.leads to service_role;
grant update on public.leads to service_role;

\i /work/supabase/migrations/202612010001_lead_magnet_resource_confirmation.sql

insert into storage.objects values ('lead-magnet-resources'), ('legacy');
insert into lead_magnets(id,user_id,file_url,is_active) values ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000010', 'private://fixture', true);
insert into leads (id,user_id,email) values
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000010', 'test@example.invalid'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000010', 'other@example.invalid');

set role anon;
do $$
begin
  if (select count(*) from storage.objects) <> 1 then raise exception 'private bucket readable'; end if;
  if has_table_privilege('public.lead_magnet_resource_requests', 'SELECT')
     or has_function_privilege('public.confirm_lead_magnet_resource(text,text)', 'EXECUTE')
     or has_function_privilege('public.issue_lead_magnet_resource(uuid,uuid,text,text,text,text,boolean)', 'EXECUTE') then
    raise exception 'unexpected anon grant';
  end if;
end $$;
reset role;

set role authenticated;
do $$
begin
  if (select count(*) from storage.objects) <> 1 then raise exception 'private bucket readable'; end if;
  if has_table_privilege('public.lead_magnet_resource_requests', 'SELECT')
     or has_function_privilege('public.confirm_lead_magnet_resource(text,text)', 'EXECUTE') then
    raise exception 'unexpected authenticated grant';
  end if;
end $$;
reset role;

set role service_role;
do $$
declare
  magnet uuid := '00000000-0000-0000-0000-000000000001';
  lead_one uuid := '00000000-0000-0000-0000-000000000002';
  lead_two uuid := '00000000-0000-0000-0000-000000000003';
  recipient_one text := encode(sha256(convert_to('test@example.invalid','UTF8')), 'hex');
  recipient_two text := encode(sha256(convert_to('other@example.invalid','UTF8')), 'hex');
begin
  if not issue_lead_magnet_resource(magnet, lead_one, 'fixture', 'pt', 'first', recipient_one, false) then raise exception 'issue failed'; end if;
  if issue_lead_magnet_resource(magnet, lead_two, 'fixture', 'pt', 'second', recipient_one, true) then raise exception 'recipient cooldown bypassed'; end if;
  if confirm_lead_magnet_resource('first', 'download') is distinct from 'pt' then raise exception 'confirmation failed'; end if;
  if confirm_lead_magnet_resource('first', 'second-download') is not null then raise exception 'confirmation replay'; end if;
  if not exists (select 1 from leads where id = lead_one and email_confirmed_at is not null and not marketing_opt_in) then raise exception 'marketing separation failed'; end if;
  if not issue_lead_magnet_resource(magnet, lead_two, 'fixture', 'fr', 'other', recipient_two, true) then raise exception 'second issue failed'; end if;
  if (select marketing_opt_in from leads where id = lead_two) then raise exception 'marketing applied before confirmation'; end if;
  if confirm_lead_magnet_resource('other', 'other-download') is distinct from 'fr' then raise exception 'second confirmation failed'; end if;
  if not exists (select 1 from leads where id = lead_two and email_confirmed_at is not null and marketing_opt_in) then raise exception 'explicit marketing request lost'; end if;
end $$;
