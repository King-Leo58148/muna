-- ============================================================================
-- MUNA — Production Email Verification & Hardened RLS Security
-- Run this in your Supabase Dashboard -> SQL Editor -> New query
-- ============================================================================

-- 1. Track email verification status on profiles (read-only to users)
alter table public.profiles
  add column if not exists email_verified boolean not null default false;

-- Backfill existing verified users
update public.profiles p
set email_verified = (u.email_confirmed_at is not null)
from auth.users u
where u.id = p.id;

-- Keep profiles.email_verified synced with auth.users.email_confirmed_at
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.profiles (id, email, full_name, email_verified)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    (new.email_confirmed_at is not null)
  )
  on conflict (id) do update
    set email = excluded.email,
        email_verified = (new.email_confirmed_at is not null),
        updated_at = now();
  return new;
end;
$$;

create or replace function public.handle_user_email_verified()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if new.email_confirmed_at is distinct from old.email_confirmed_at
     or new.email is distinct from old.email then
    update public.profiles
    set
      email = coalesce(new.email, email),
      email_verified = (new.email_confirmed_at is not null),
      updated_at = now()
    where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_updated_verification on auth.users;
create trigger on_auth_user_updated_verification
  after update of email_confirmed_at, email on auth.users
  for each row execute function public.handle_user_email_verified();

-- Prevent users from spoofing email_verified on their own profile row
create or replace function public.protect_profile_verification_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.email_verified := old.email_verified;
    new.email := old.email;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_verification on public.profiles;
create trigger trg_protect_profile_verification
  before update on public.profiles
  for each row execute function public.protect_profile_verification_fields();

-- 2. Authoritative Email Verification Helper
create or replace function public.is_email_verified()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from auth.users u
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
  );
$$;

-- 3. Harden Tenant Helpers to Require Verified Email
create or replace function public.is_org_member(org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_email_verified()
    and exists (
      select 1
      from public.memberships m
      join public.organisations o on o.id = m.organisation_id
      where m.organisation_id = org_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and o.status = 'active'
    );
$$;

create or replace function public.has_org_role(org_id uuid, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.is_email_verified()
    and exists (
      select 1
      from public.memberships m
      join public.organisations o on o.id = m.organisation_id
      where m.organisation_id = org_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and o.status = 'active'
        and m.role = any (allowed_roles)
    );
$$;

-- 4. Enforce Email Verification in Core RPCs
create or replace function public.create_organisation(org_name text, org_slug text default null)
returns public.organisations
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_clean_name text := trim(coalesce(org_name, ''));
  v_slug text;
  v_org public.organisations;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.is_email_verified() then
    raise exception 'Please verify your email address before creating an organisation';
  end if;

  if char_length(v_clean_name) < 2 then
    raise exception 'Organisation name must be at least 2 characters';
  end if;

  if org_slug is not null and trim(org_slug) <> '' then
    v_slug := lower(trim(org_slug));
  else
    v_slug := regexp_replace(lower(v_clean_name), '[^a-z0-9]+', '-', 'g');
    v_slug := trim(both '-' from v_slug);
    if char_length(v_slug) < 2 then
      v_slug := 'org';
    end if;
    if exists (select 1 from public.organisations where slug = v_slug) then
      v_slug := left(v_slug, 54) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    end if;
  end if;

  insert into public.organisations (name, slug, created_by)
  values (v_clean_name, v_slug, v_user_id)
  returning * into v_org;

  insert into public.memberships (organisation_id, user_id, role, status)
  values (v_org.id, v_user_id, 'owner', 'active');

  insert into public.audit_logs (organisation_id, actor_id, action, target_type, target_id, metadata)
  values (
    v_org.id,
    v_user_id,
    'organisation.created',
    'organisation',
    v_org.id::text,
    jsonb_build_object('name', v_org.name, 'slug', v_org.slug)
  );

  return v_org;
end;
$$;

create or replace function public.accept_invitation(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_user_email text;
  v_hash text;
  v_inv public.invitations;
  v_org_status text;
  v_existing_status text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.is_email_verified() then
    raise exception 'Please verify your email address before accepting an invitation';
  end if;

  v_hash := encode(sha256(convert_to(upper(trim(coalesce(p_code, ''))), 'utf8')), 'hex');

  select * into v_inv
  from public.invitations
  where code_hash = v_hash
  for update;

  if not found then
    raise exception 'Invalid invitation code';
  end if;

  if v_inv.revoked_at is not null then
    raise exception 'This invitation has been revoked';
  end if;

  if v_inv.expires_at <= now() then
    raise exception 'This invitation has expired';
  end if;

  select status into v_org_status
  from public.organisations
  where id = v_inv.organisation_id;

  if v_org_status <> 'active' then
    raise exception 'This organisation is not currently accepting members';
  end if;

  if v_inv.email is not null then
    select lower(email) into v_user_email from auth.users where id = v_user_id;
    if v_user_email is distinct from v_inv.email then
      raise exception 'This invitation is restricted to a different email address';
    end if;
  end if;

  select status into v_existing_status
  from public.memberships
  where organisation_id = v_inv.organisation_id
    and user_id = v_user_id;

  if v_existing_status = 'active' then
    return jsonb_build_object(
      'status', 'already_member',
      'organisation_id', v_inv.organisation_id
    );
  end if;

  if v_inv.uses_count >= v_inv.max_uses then
    raise exception 'This invitation has reached its maximum number of uses';
  end if;

  insert into public.memberships (organisation_id, user_id, role, status)
  values (v_inv.organisation_id, v_user_id, v_inv.role, 'active')
  on conflict (organisation_id, user_id)
  do update set status = 'active', updated_at = now();

  update public.invitations
  set uses_count = uses_count + 1
  where id = v_inv.id;

  insert into public.audit_logs (organisation_id, actor_id, action, target_type, target_id, metadata)
  values (
    v_inv.organisation_id,
    v_user_id,
    'invitation.accepted',
    'invitation',
    v_inv.id::text,
    jsonb_build_object('role', v_inv.role)
  );

  return jsonb_build_object(
    'status', 'joined',
    'organisation_id', v_inv.organisation_id,
    'role', v_inv.role
  );
end;
$$;

-- 5. Prevent Privilege Escalation on Memberships (Only Owners can assign/modify 'owner')
create or replace function public.guard_membership_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_remaining_owners int;
begin
  if current_user in ('authenticated', 'anon') then
    if (new.role = 'owner' or old.role = 'owner')
       and not public.has_org_role(old.organisation_id, array['owner']) then
      raise exception 'Only an organisation owner can assign or modify the owner role';
    end if;

    if old.role = 'owner' and (new.role <> 'owner' or new.status <> 'active') then
      select count(*) into v_remaining_owners
      from public.memberships
      where organisation_id = old.organisation_id
        and role = 'owner'
        and status = 'active'
        and id <> old.id;

      if v_remaining_owners = 0 then
        raise exception 'Organisation must retain at least one active owner';
      end if;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_guard_membership_changes on public.memberships;
create trigger trg_guard_membership_changes
  before update on public.memberships
  for each row execute function public.guard_membership_changes();

-- 6. Safe UUID Parser for Storage RLS (prevents invalid UUID cast errors on malformed paths)
create or replace function public.try_parse_uuid(val text)
returns uuid
language plpgsql
immutable
as $$
begin
  return val::uuid;
exception when others then
  return null;
end;
$$;

drop policy if exists "Authenticated org members can read authorised storage objects" on storage.objects;
create policy "Authenticated org members can read authorised storage objects"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id in ('assessment-media', 'attempt-drawings')
    and public.try_parse_uuid((storage.foldername(name))[1]) is not null
    and (
      public.has_org_role(public.try_parse_uuid((storage.foldername(name))[1]), array['owner', 'admin', 'mentor'])
      or (
        bucket_id = 'assessment-media'
        and public.is_org_member(public.try_parse_uuid((storage.foldername(name))[1]))
      )
      or (
        bucket_id = 'attempt-drawings'
        and owner = auth.uid()
        and public.is_email_verified()
      )
    )
  );

drop policy if exists "Authenticated users can upload to their org/attempt folder" on storage.objects;
create policy "Authenticated users can upload to their org/attempt folder"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id in ('assessment-media', 'attempt-drawings')
    and public.try_parse_uuid((storage.foldername(name))[1]) is not null
    and (
      (
        bucket_id = 'assessment-media'
        and public.has_org_role(public.try_parse_uuid((storage.foldername(name))[1]), array['owner', 'admin', 'mentor'])
      )
      or (
        bucket_id = 'attempt-drawings'
        and public.is_org_member(public.try_parse_uuid((storage.foldername(name))[1]))
      )
    )
  );

-- 7. Lock Down Anonymous Access Across All Public Tables & RPCs
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

revoke execute on function public.is_email_verified() from public, anon;
revoke execute on function public.is_org_member(uuid) from public, anon;
revoke execute on function public.has_org_role(uuid, text[]) from public, anon;
revoke execute on function public.create_organisation(text, text) from public, anon;
revoke execute on function public.create_invitation(uuid, text, text, int, int) from public, anon;
revoke execute on function public.accept_invitation(text) from public, anon;
revoke execute on function public.start_attempt(uuid) from public, anon;
revoke execute on function public.save_response(uuid, uuid, jsonb) from public, anon;
revoke execute on function public.submit_attempt(uuid) from public, anon;
revoke execute on function public.grade_response(uuid, numeric, text) from public, anon;
revoke execute on function public.release_results(uuid) from public, anon;
revoke execute on function public.grant_extra_attempt(uuid, uuid, text, int) from public, anon;
revoke execute on function public.record_security_event(uuid, text, timestamptz, jsonb) from public, anon;

grant execute on function public.is_email_verified() to authenticated;
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.has_org_role(uuid, text[]) to authenticated;
grant execute on function public.create_organisation(text, text) to authenticated;
grant execute on function public.create_invitation(uuid, text, text, int, int) to authenticated;
grant execute on function public.accept_invitation(text) to authenticated;
grant execute on function public.start_attempt(uuid) to authenticated;
grant execute on function public.save_response(uuid, uuid, jsonb) to authenticated;
grant execute on function public.submit_attempt(uuid) to authenticated;
grant execute on function public.grade_response(uuid, numeric, text) to authenticated;
grant execute on function public.release_results(uuid) to authenticated;
grant execute on function public.grant_extra_attempt(uuid, uuid, text, int) to authenticated;
grant execute on function public.record_security_event(uuid, text, timestamptz, jsonb) to authenticated;
