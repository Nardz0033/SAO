-- Store Web Push subscriptions per account and dispatch only for users who opted in.
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

alter table public.notification_preferences
  add column if not exists browser_push_enabled boolean not null default false;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint push_subscriptions_user_endpoint_unique unique (user_id, endpoint)
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (user_id, endpoint, p256dh, auth, expires_at) on public.push_subscriptions to authenticated;
grant update (p256dh, auth, expires_at, updated_at) on public.push_subscriptions to authenticated;

create policy "users read own push subscriptions" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "users create own push subscriptions" on public.push_subscriptions
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "users update own push subscriptions" on public.push_subscriptions
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy "users delete own push subscriptions" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

create trigger push_subscriptions_set_updated_at before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

create or replace function private.dispatch_web_push_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text := 'https://dluxhzfuugdzyjrbqmsa.supabase.co';
  webhook_secret text;
begin
  if not exists (select 1 from public.notification_preferences p
    where p.user_id = new.recipient_id and p.browser_push_enabled)
    or not exists (select 1 from public.push_subscriptions s where s.user_id = new.recipient_id) then
    return new;
  end if;

  select d.decrypted_secret into webhook_secret
  from vault.decrypted_secrets d
  where d.name = 'sao_push_webhook_secret';

  if webhook_secret is null then
    raise warning 'Web Push delivery secret is not configured';
    return new;
  end if;

  perform net.http_post(
    url := project_url || '/functions/v1/push-notifications',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', webhook_secret),
    body := jsonb_build_object('type', 'INSERT', 'table', 'notifications', 'schema', 'public', 'record', to_jsonb(new)),
    timeout_milliseconds := 5000
  );
  return new;
end;
$$;
revoke all on function private.dispatch_web_push_notification() from public, anon, authenticated;

create trigger notification_web_push_after_insert
  after insert on public.notifications
  for each row execute function private.dispatch_web_push_notification();
