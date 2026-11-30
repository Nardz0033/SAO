-- PostgREST upsert updates every supplied column when the endpoint already exists.
-- Allow owners to update those fields while RLS continues to restrict rows to auth.uid().
grant update (user_id, endpoint, p256dh, auth, expires_at, updated_at)
  on public.push_subscriptions to authenticated;
