/* Profile pictures.

   One public bucket, because a picture is shown in the app's own header and a
   signed address would expire in the middle of a session.
   Writes are the owner's alone: a file may only be put in, replaced in or
   removed from the folder named for the signed-in user's own id, so nobody can
   overwrite another person's picture. The bucket caps size and type as well,
   which is the backstop if the browser's own shrinking is skipped. */
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 1048576, array['image/webp','image/jpeg','image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

/* No policy lets the public read the bucket's listing, on purpose: the bucket is
   public, so a picture is fetched by its address without one, and a listing
   would let anyone enumerate every user's id from the folder names. A person
   can see their own folder, which the storage API needs in order to remove a
   file they own. */
drop policy if exists "People see their own profile pictures" on storage.objects;
create policy "People see their own profile pictures"
  on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "People add their own profile picture" on storage.objects;
create policy "People add their own profile picture"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "People replace their own profile picture" on storage.objects;
create policy "People replace their own profile picture"
  on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "People remove their own profile picture" on storage.objects;
create policy "People remove their own profile picture"
  on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
