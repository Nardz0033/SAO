alter table public.announcements
  add column if not exists image_path text;

grant delete on public.announcements to authenticated;
grant select (id, title, content, category, published_at, is_pinned, image_path)
  on public.announcements to anon;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sao-announcement-images', 'sao-announcement-images', true, 10485760, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "authorized staff upload announcement images"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'sao-announcement-images' and (select private.is_staff_or_admin()));

create policy "authorized staff delete announcement images"
  on storage.objects for delete to authenticated
  using (bucket_id = 'sao-announcement-images' and (select private.is_staff_or_admin()));
