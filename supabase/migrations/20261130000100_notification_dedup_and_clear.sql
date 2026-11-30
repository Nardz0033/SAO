-- Keep one account-registration alert per administrator and registered profile.
with ranked_account_notifications as (
  select id,
         row_number() over (
           partition by recipient_id, related_entity_id
           order by created_at, id
         ) as row_number
  from public.notifications
  where notification_type = 'account_registration'
    and related_entity_type = 'profile'
    and related_entity_id is not null
)
delete from public.notifications n
using ranked_account_notifications d
where n.id = d.id
  and d.row_number > 1;

create unique index notifications_account_registration_once_idx
  on public.notifications (recipient_id, related_entity_id)
  where notification_type = 'account_registration'
    and related_entity_type = 'profile'
    and related_entity_id is not null;

create or replace function private.notify_admin_new_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications(recipient_id,title,message,notification_type,related_entity_type,related_entity_id)
  select r.user_id,'New student account','A new student account has registered.','account_registration','profile',new.id
  from public.user_roles r
  where r.role in ('admin','super_admin')
  on conflict (recipient_id, related_entity_id)
    where notification_type = 'account_registration'
      and related_entity_type = 'profile'
      and related_entity_id is not null
  do nothing;
  return new;
end $$;

drop policy if exists "notifications delete own" on public.notifications;
create policy "notifications delete own" on public.notifications
  for delete to authenticated using (recipient_id = (select auth.uid()));
grant delete on public.notifications to authenticated;
