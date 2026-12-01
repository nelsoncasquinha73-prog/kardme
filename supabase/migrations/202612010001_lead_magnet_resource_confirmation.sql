begin;
alter table public.lead_magnets add column resource_delivery_mode text
  check (resource_delivery_mode in ('immediate', 'confirmed')),
  add column resource_transactional_copy_reviewed boolean not null default false;

insert into storage.buckets (id, name, public)
values ('lead-magnet-resources', 'lead-magnet-resources', false)
on conflict (id) do nothing;
do $$
begin
  if exists (select 1 from storage.buckets where id = 'lead-magnet-resources' and public)
     or exists (select 1 from storage.objects where bucket_id = 'lead-magnet-resources') then
    raise exception 'expected a new private resource bucket';
  end if;
end $$;

create policy lead_magnet_resources_are_server_only
on storage.objects as restrictive
for all to anon, authenticated
using (bucket_id <> 'lead-magnet-resources')
with check (bucket_id <> 'lead-magnet-resources');

create table public.lead_magnet_resource_requests (
  magnet_id uuid not null references public.lead_magnets(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  recipient_hash text not null,
  marketing_requested boolean not null,
  resource_path text not null,
  locale text not null,
  token_hash text not null unique,
  download_hash text unique,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  primary key (magnet_id, recipient_hash)
);
alter table public.lead_magnet_resource_requests enable row level security;
revoke all on public.lead_magnet_resource_requests from public, anon, authenticated;
grant select, update, delete on public.lead_magnet_resource_requests to service_role;

create function public.issue_lead_magnet_resource(p_magnet uuid, p_lead uuid, p_path text, p_locale text, p_token text, p_recipient text, p_marketing boolean)
returns boolean language sql security invoker set search_path = '' as $$
  with issued as (
    insert into public.lead_magnet_resource_requests as request
      (magnet_id, lead_id, recipient_hash, marketing_requested, resource_path, locale, token_hash, expires_at)
    values (p_magnet, p_lead, p_recipient, p_marketing, p_path, p_locale, p_token, now() + interval '24 hours')
    on conflict (magnet_id, recipient_hash) do update
      set lead_id = excluded.lead_id, marketing_requested = excluded.marketing_requested, resource_path = excluded.resource_path, locale = excluded.locale, token_hash = excluded.token_hash,
          issued_at = excluded.issued_at, expires_at = excluded.expires_at, confirmed_at = null, download_hash = null
      where request.issued_at <= now() - interval '5 minutes'
    returning 1
  )
  select exists (select 1 from issued);
$$;
grant insert on public.lead_magnet_resource_requests to service_role;
revoke all on function public.issue_lead_magnet_resource(uuid, uuid, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.issue_lead_magnet_resource(uuid, uuid, text, text, text, text, boolean) to service_role;
create function public.confirm_lead_magnet_resource(p_token text, p_download text)
returns text language sql security invoker set search_path = '' as $$
  with confirmed as (
    update public.lead_magnet_resource_requests as request
    set confirmed_at = now(), download_hash = p_download
    from public.lead_magnets as magnet, public.leads as lead
    where request.token_hash = p_token and request.confirmed_at is null and request.expires_at > now()
      and magnet.id = request.magnet_id and magnet.is_active
      and magnet.file_url = 'private://' || request.resource_path
      and lead.id = request.lead_id and lead.user_id = magnet.user_id
      and request.recipient_hash = encode(sha256(convert_to(lower(btrim(lead.email)), 'UTF8')), 'hex')
    returning request.lead_id, request.locale, request.marketing_requested
  ), updated as (
    update public.leads as lead
    set email_confirmed_at = coalesce(lead.email_confirmed_at, now()),
        marketing_opt_in = case when confirmed.marketing_requested then true else lead.marketing_opt_in end
    from confirmed where lead.id = confirmed.lead_id
    returning confirmed.locale
  )
  select locale from updated;
$$;
revoke all on function public.confirm_lead_magnet_resource(text, text) from public, anon, authenticated;
grant execute on function public.confirm_lead_magnet_resource(text, text) to service_role;
commit;
