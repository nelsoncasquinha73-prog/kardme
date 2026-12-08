alter table public.lead_magnets
  add column if not exists show_success_message boolean default true,
  add column if not exists success_message text;
