-- ============================================================================
-- MUNA — Database-Level Per-User Rate Limiting for RPCs
-- Run this in your Supabase Dashboard -> SQL Editor -> New query
-- ============================================================================

-- 1. Rate Limit Buckets Table (not exposed to client roles)
create table if not exists public.rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  request_count int not null default 1
);

alter table public.rate_limits enable row level security;

-- Lock down direct client access completely; only SECURITY DEFINER helpers touch this table
revoke all on table public.rate_limits from public, anon, authenticated;

-- 2. Atomic Fixed-Window Rate Limit Check
create or replace function public.check_rate_limit(
  p_action text,
  p_max_requests int,
  p_window_seconds int
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_key text;
  v_now timestamptz := now();
  v_window interval := (greatest(1, p_window_seconds) || ' seconds')::interval;
  v_count int;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  v_key := p_action || ':' || v_user_id::text;

  insert into public.rate_limits (key, window_start, request_count)
  values (v_key, v_now, 1)
  on conflict (key) do update
    set
      request_count = case
        when public.rate_limits.window_start + v_window <= v_now then 1
        else public.rate_limits.request_count + 1
      end,
      window_start = case
        when public.rate_limits.window_start + v_window <= v_now then v_now
        else public.rate_limits.window_start
      end
  returning request_count into v_count;

  if v_count > p_max_requests then
    raise exception 'Too many requests. Please wait a moment and try again.'
      using errcode = '42901';
  end if;
end;
$$;

revoke execute on function public.check_rate_limit(text, int, int) from public, anon, authenticated;

-- 3. Apply Rate Limits to Sensitive RPCs

-- 3a. accept_invitation: max 5 attempts per 15 minutes per user (anti brute-force)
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

  perform public.check_rate_limit('accept_invitation', 5, 900);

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

-- 3b. create_organisation: max 5 per hour per user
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

  perform public.check_rate_limit('create_organisation', 5, 3600);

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

-- 3c. create_invitation: max 20 per hour per user
create or replace function public.create_invitation(
  p_org_id uuid,
  p_role text default 'mentee',
  p_email text default null,
  p_max_uses int default 1,
  p_expires_in_hours int default 168
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_code text;
  v_hash text;
  v_inv public.invitations;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.has_org_role(p_org_id, array['owner', 'admin', 'mentor']) then
    raise exception 'Permission denied';
  end if;

  perform public.check_rate_limit('create_invitation', 20, 3600);

  if p_role not in ('admin', 'mentor', 'mentee') then
    raise exception 'Invalid role';
  end if;

  if p_role in ('admin', 'mentor') and not public.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners or admins can invite mentors or admins';
  end if;

  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  v_hash := encode(sha256(convert_to(v_code, 'utf8')), 'hex');

  insert into public.invitations (
    organisation_id, created_by, email, code_hash, role, max_uses, expires_at
  )
  values (
    p_org_id,
    v_user_id,
    nullif(lower(trim(coalesce(p_email, ''))), ''),
    v_hash,
    p_role,
    greatest(1, least(coalesce(p_max_uses, 1), 1000)),
    now() + (greatest(1, coalesce(p_expires_in_hours, 168)) || ' hours')::interval
  )
  returning * into v_inv;

  insert into public.audit_logs (organisation_id, actor_id, action, target_type, target_id, metadata)
  values (
    p_org_id,
    v_user_id,
    'invitation.created',
    'invitation',
    v_inv.id::text,
    jsonb_build_object('role', v_inv.role, 'max_uses', v_inv.max_uses, 'expires_at', v_inv.expires_at)
  );

  return jsonb_build_object(
    'id', v_inv.id,
    'code', v_code,
    'role', v_inv.role,
    'max_uses', v_inv.max_uses,
    'expires_at', v_inv.expires_at
  );
end;
$$;

-- 3d. start_attempt: max 10 per minute per user
create or replace function public.start_attempt(p_assessment_id uuid)
returns public.attempts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_assessment public.assessments;
  v_existing public.attempts;
  v_attempt_count int;
  v_extra_attempts int := 0;
  v_max_score numeric;
  v_expires_at timestamptz;
  v_new public.attempts;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform public.check_rate_limit('start_attempt', 10, 60);

  select * into v_assessment
  from public.assessments
  where id = p_assessment_id;

  if not found then
    raise exception 'Assessment not found';
  end if;

  if not public.is_org_member(v_assessment.organisation_id) then
    raise exception 'You are not a member of this organisation';
  end if;

  if v_assessment.status <> 'published' then
    raise exception 'Assessment is not currently open';
  end if;

  if v_assessment.starts_at is not null and now() < v_assessment.starts_at then
    raise exception 'Assessment has not started yet';
  end if;

  if v_assessment.ends_at is not null and now() > v_assessment.ends_at then
    raise exception 'Assessment deadline has passed';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_assessment_id::text || ':' || v_user_id::text));

  select * into v_existing
  from public.attempts
  where assessment_id = p_assessment_id
    and mentee_id = v_user_id
    and status = 'in_progress'
  limit 1;

  if found then
    return v_existing;
  end if;

  select count(*) into v_attempt_count
  from public.attempts
  where assessment_id = p_assessment_id
    and mentee_id = v_user_id;

  select coalesce(sum(extra_attempts), 0) into v_extra_attempts
  from public.attempt_overrides
  where assessment_id = p_assessment_id
    and mentee_id = v_user_id;

  if v_attempt_count >= (v_assessment.max_attempts + v_extra_attempts) then
    raise exception 'Maximum number of attempts (%) reached', (v_assessment.max_attempts + v_extra_attempts);
  end if;

  select coalesce(sum(points), 0) into v_max_score
  from public.questions
  where assessment_id = p_assessment_id;

  if v_assessment.time_limit_minutes is not null then
    v_expires_at := now() + (v_assessment.time_limit_minutes || ' minutes')::interval;
  end if;

  insert into public.attempts (
    organisation_id, assessment_id, mentee_id, attempt_number, status, expires_at, max_score
  )
  values (
    v_assessment.organisation_id,
    p_assessment_id,
    v_user_id,
    v_attempt_count + 1,
    'in_progress',
    v_expires_at,
    v_max_score
  )
  returning * into v_new;

  return v_new;
end;
$$;

-- 3e. save_response: max 120 per minute per user (supports rapid autosave)
create or replace function public.save_response(
  p_attempt_id uuid,
  p_question_id uuid,
  p_payload jsonb
)
returns public.responses
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_attempt public.attempts;
  v_resp public.responses;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform public.check_rate_limit('save_response', 120, 60);

  select * into v_attempt
  from public.attempts
  where id = p_attempt_id
    and mentee_id = v_user_id
  for update;

  if not found then
    raise exception 'Attempt not found';
  end if;

  if v_attempt.status <> 'in_progress' then
    raise exception 'Attempt is already closed (%)', v_attempt.status;
  end if;

  if v_attempt.expires_at is not null and now() > v_attempt.expires_at + interval '15 seconds' then
    raise exception 'Attempt time limit has expired';
  end if;

  insert into public.responses (organisation_id, attempt_id, question_id, answer_payload, updated_at)
  values (v_attempt.organisation_id, p_attempt_id, p_question_id, coalesce(p_payload, '{}'::jsonb), now())
  on conflict (attempt_id, question_id)
  do update set answer_payload = excluded.answer_payload, updated_at = now()
  returning * into v_resp;

  return v_resp;
end;
$$;

-- 3f. record_security_event: max 60 per minute per user
create or replace function public.record_security_event(
  p_attempt_id uuid,
  p_event_type text,
  p_client_ts timestamptz default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_attempt public.attempts;
  v_profile text;
  v_event public.security_events;
  v_terminated boolean := false;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform public.check_rate_limit('record_security_event', 60, 60);

  select * into v_attempt
  from public.attempts
  where id = p_attempt_id
    and mentee_id = v_user_id
  for update;

  if not found then
    raise exception 'Attempt not found';
  end if;

  select security_profile into v_profile
  from public.assessments
  where id = v_attempt.assessment_id;

  insert into public.security_events (
    organisation_id, attempt_id, mentee_id, event_type, client_ts, metadata
  )
  values (
    v_attempt.organisation_id, p_attempt_id, v_user_id, p_event_type, p_client_ts, coalesce(p_metadata, '{}'::jsonb)
  )
  returning * into v_event;

  if v_attempt.status = 'in_progress'
     and v_profile = 'strict'
     and p_event_type = 'visibility_hidden' then
    perform public.submit_attempt(p_attempt_id);

    update public.attempts
    set status = 'terminated_focus_lost'
    where id = p_attempt_id;

    insert into public.audit_logs (organisation_id, actor_id, action, target_type, target_id, metadata)
    values (
      v_attempt.organisation_id,
      v_user_id,
      'attempt.terminated_focus_lost',
      'attempt',
      p_attempt_id::text,
      jsonb_build_object('event_id', v_event.id, 'event_type', p_event_type)
    );

    v_terminated := true;
  end if;

  return jsonb_build_object(
    'event_id', v_event.id,
    'terminated', v_terminated
  );
end;
$$;
