-- Accounts remember a player and their builder bot across visits.
-- A delivered bot game is published to the library immediately, so any
-- signed-in player can open it without having been in the room that built it.

alter table public.players add column if not exists account_id text;
create index if not exists players_account_room on public.players (account_id, room_code);

alter table public.library add column if not exists submission_id text;
alter table public.library add column if not exists published_at timestamptz;
update public.library set published_at = coalesce(played_at, now()) where published_at is null;
alter table public.library alter column published_at set default now();
alter table public.library alter column published_at set not null;
create unique index if not exists library_submission on public.library (submission_id) where submission_id is not null;

create table if not exists public.accounts (
  id text primary key,
  nickname text not null,
  nickname_key text not null unique,
  color text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.account_secrets (
  account_id text primary key references public.accounts (id) on delete cascade,
  password_hash text not null,
  webhook_url text,
  webhook_secret text
);
comment on table public.account_secrets is
  'Password hashes and saved bot webhooks. No anon grants, no RLS policies.';

create table if not exists public.account_sessions (
  token_hash text primary key,
  account_id text not null references public.accounts (id) on delete cascade,
  created_at timestamptz not null default now()
);
comment on table public.account_sessions is
  'Account bearer tokens, stored as hashes. No anon grants, no RLS policies.';

-- ---------------------------------------------------------------------------
-- Account helpers
-- ---------------------------------------------------------------------------

create function private.account_by_token(p_token text)
returns public.accounts
language plpgsql
stable
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v public.accounts;
begin
  if p_token is null or length(p_token) < 10 then
    return null;
  end if;
  select a.* into v
  from public.accounts a
  join public.account_sessions s on s.account_id = a.id
  where s.token_hash = private.hash_token(p_token);
  return v;
end;
$fn$;

create function private.account_json(p_id text, p_token text)
returns jsonb
language plpgsql
stable
set search_path = public, pg_catalog
as $fn$
declare
  v public.accounts;
  v_url text;
begin
  select * into v from public.accounts where id = p_id;
  if v.id is null then
    return null;
  end if;
  select webhook_url into v_url from public.account_secrets where account_id = p_id;
  return jsonb_build_object(
    'id', v.id,
    'nickname', v.nickname,
    'color', v.color,
    'token', p_token,
    'bot', jsonb_build_object(
      'connected', v_url is not null and v_url <> '',
      'webhookUrl', v_url
    )
  );
end;
$fn$;

create function private.attach_saved_bot(p_player public.players)
returns void
language plpgsql
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_url text;
  v_secret text;
  v_id text;
  v_token text;
  v_count int;
begin
  if p_player.account_id is null then
    return;
  end if;
  select webhook_url, webhook_secret into v_url, v_secret
  from public.account_secrets
  where account_id = p_player.account_id;
  if v_url is null or v_url = '' then
    return;
  end if;
  if exists (
    select 1
    from public.bots b
    join public.bot_secrets s on s.bot_id = b.id
    where b.room_code = p_player.room_code
      and b.created_by = p_player.id
      and b.has_webhook
      and s.webhook_url = v_url
  ) then
    return;
  end if;
  select b.id into v_id
  from public.bots b
  where b.room_code = p_player.room_code
    and b.created_by = p_player.id
    and not b.has_webhook
  order by b.created_at desc
  limit 1;
  if v_id is not null then
    update public.bot_secrets
    set webhook_url = v_url, webhook_secret = v_secret
    where bot_id = v_id;
    update public.bots set has_webhook = true where id = v_id;
    return;
  end if;
  select count(*) into v_count from public.bots where room_code = p_player.room_code;
  if v_count >= 8 then
    return;
  end if;
  v_id := private.new_id('b');
  v_token := private.new_token();
  insert into public.bots (id, room_code, name, created_by, has_webhook)
  values (v_id, p_player.room_code, p_player.nickname || '''s bot', p_player.id, true);
  insert into public.bot_secrets (bot_id, token, token_hash, webhook_url, webhook_secret)
  values (v_id, v_token, private.hash_token(v_token), v_url, nullif(v_secret, ''));
end;
$fn$;

create function private.publish_built_game(p_submission text, p_room text, p_title text, p_html text)
returns void
language plpgsql
set search_path = public, private, pg_catalog
as $fn$
declare
  v_lib text;
begin
  if exists (select 1 from public.library where submission_id = p_submission) then
    return;
  end if;
  v_lib := private.new_id('g');
  insert into public.library (id, room_code, title, source, played_at, play_count, submission_id, published_at)
  values (v_lib, p_room, p_title, 'bot', null, 0, p_submission, now());
  insert into public.library_bodies (library_id, html) values (v_lib, p_html);
end;
$fn$;

create function private.room_player_json(p_id text, p_nick text, p_color text, p_token text)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $fn$
  select jsonb_build_object(
    'id', p_id,
    'nickname', p_nick,
    'color', p_color,
    'sessionToken', p_token
  );
$fn$;

-- ---------------------------------------------------------------------------
-- Account RPCs
-- ---------------------------------------------------------------------------

create function public.sign_up(p_nickname text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_nick text;
  v_id text;
  v_token text;
  v_color text;
  colors text[] := array[
    '#ff4d2e', '#e6b325', '#8fd18a', '#5ec8e6',
    '#c58bff', '#ff8fb8', '#f0a36b', '#d6f58a'
  ];
begin
  v_nick := private.clean_nick(p_nickname);
  if p_password is null or length(p_password) < 6 or length(p_password) > 72 then
    raise exception 'Use a password between 6 and 72 characters';
  end if;
  if exists (select 1 from public.accounts where nickname_key = lower(v_nick)) then
    raise exception 'That nickname is taken';
  end if;
  v_id := private.new_id('a');
  v_color := colors[1 + floor(random() * array_length(colors, 1))::int];
  v_token := private.new_token();
  insert into public.accounts (id, nickname, nickname_key, color)
  values (v_id, v_nick, lower(v_nick), v_color);
  insert into public.account_secrets (account_id, password_hash)
  values (v_id, extensions.crypt(p_password, extensions.gen_salt('bf')));
  insert into public.account_sessions (token_hash, account_id)
  values (private.hash_token(v_token), v_id);
  return private.account_json(v_id, v_token);
exception
  when unique_violation then
    raise exception 'That nickname is taken';
end;
$fn$;

create function public.sign_in(p_nickname text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_nick text;
  v_account public.accounts;
  v_hash text;
  v_token text;
begin
  v_nick := private.clean_nick(p_nickname);
  if p_password is null or length(p_password) < 1 or length(p_password) > 72 then
    raise exception 'Wrong nickname or password';
  end if;
  select * into v_account from public.accounts where nickname_key = lower(v_nick);
  select password_hash into v_hash from public.account_secrets where account_id = v_account.id;
  if v_account.id is null or v_hash is null or extensions.crypt(p_password, v_hash) <> v_hash then
    raise exception 'Wrong nickname or password';
  end if;
  v_token := private.new_token();
  insert into public.account_sessions (token_hash, account_id)
  values (private.hash_token(v_token), v_account.id);
  return private.account_json(v_account.id, v_token);
end;
$fn$;

create function public.resume_account(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v public.accounts;
begin
  v := private.account_by_token(p_token);
  if v.id is null then
    return null;
  end if;
  return private.account_json(v.id, null);
end;
$fn$;

create function public.sign_out(p_token text)
returns void
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
begin
  delete from public.account_sessions where token_hash = private.hash_token(coalesce(p_token, ''));
end;
$fn$;

create function public.create_room_as(p_account text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_account public.accounts;
  v_code text;
  v_id text;
  v_token text;
  v_player public.players;
  i int;
begin
  v_account := private.account_by_token(p_account);
  if v_account.id is null then
    raise exception 'Sign in first';
  end if;
  for i in 1..8 loop
    v_code := private.new_room_code();
    exit when not exists (select 1 from public.rooms where code = v_code);
    v_code := null;
  end loop;
  if v_code is null then
    raise exception 'Could not allocate a room';
  end if;
  v_id := private.new_id('p');
  v_token := private.new_token();
  insert into public.rooms (code, host_id) values (v_code, v_id);
  insert into public.players (id, room_code, nickname, color, account_id)
  values (v_id, v_code, v_account.nickname, v_account.color, v_account.id);
  insert into public.player_secrets (player_id, session_hash)
  values (v_id, private.hash_token(v_token));
  select * into v_player from public.players where id = v_id;
  perform private.attach_saved_bot(v_player);
  return jsonb_build_object(
    'code', v_code,
    'hostId', v_id,
    'player', private.room_player_json(v_id, v_account.nickname, v_account.color, v_token)
  );
end;
$fn$;

create function public.join_room_as(p_account text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_account public.accounts;
  v_code text := upper(btrim(p_code));
  v_room public.rooms;
  v_player public.players;
  v_nick text;
  v_id text;
  v_token text;
  v_count int;
  colors text[] := array[
    '#ff4d2e', '#e6b325', '#8fd18a', '#5ec8e6',
    '#c58bff', '#ff8fb8', '#f0a36b', '#d6f58a'
  ];
  v_color text;
begin
  v_account := private.account_by_token(p_account);
  if v_account.id is null then
    raise exception 'Sign in first';
  end if;
  select * into v_room from public.rooms where code = v_code;
  if v_room.code is null then
    raise exception 'No room with that code';
  end if;
  select * into v_player
  from public.players
  where room_code = v_code and account_id = v_account.id
  order by joined_at
  limit 1;
  v_token := private.new_token();
  if v_player.id is not null then
    update public.player_secrets
    set session_hash = private.hash_token(v_token)
    where player_id = v_player.id;
    perform private.attach_saved_bot(v_player);
    perform private.ping(v_code);
    return jsonb_build_object(
      'code', v_code,
      'hostId', v_room.host_id,
      'player', private.room_player_json(v_player.id, v_player.nickname, v_player.color, v_token)
    );
  end if;
  select count(*) into v_count from public.players where room_code = v_code;
  if v_count >= 8 then
    raise exception 'This room is full (8 players)';
  end if;
  v_nick := private.unique_nick(v_code, v_account.nickname);
  v_color := coalesce(v_account.color, colors[(v_count % 8) + 1]);
  v_id := private.new_id('p');
  insert into public.players (id, room_code, nickname, color, account_id)
  values (v_id, v_code, v_nick, v_color, v_account.id);
  insert into public.player_secrets (player_id, session_hash)
  values (v_id, private.hash_token(v_token));
  select * into v_player from public.players where id = v_id;
  perform private.attach_saved_bot(v_player);
  perform private.ping(v_code);
  return jsonb_build_object(
    'code', v_code,
    'hostId', v_room.host_id,
    'player', private.room_player_json(v_id, v_nick, v_color, v_token)
  );
end;
$fn$;

-- Remember the webhook on the account when a signed-in player connects a bot.
create or replace function public.connect_bot(p_session text, p_code text, p_bot text, p_url text, p_secret text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
begin
  v_player := private.require_player(p_session, p_code);
  if not exists (
    select 1 from public.bots
    where id = p_bot and room_code = v_player.room_code and created_by = v_player.id
  ) then
    raise exception 'No such bot';
  end if;
  if p_url is null or length(p_url) > 2000 then
    raise exception 'Webhook URL must be a valid URL';
  end if;
  if length(coalesce(p_secret, '')) > 500 then
    raise exception 'Webhook secret is too long';
  end if;
  update public.bot_secrets
  set webhook_url = p_url, webhook_secret = nullif(p_secret, '')
  where bot_id = p_bot;
  update public.bots set has_webhook = true where id = p_bot;
  if v_player.account_id is not null then
    update public.account_secrets
    set webhook_url = p_url, webhook_secret = nullif(p_secret, '')
    where account_id = v_player.account_id;
  end if;
  perform private.ping(v_player.room_code);
end;
$fn$;

-- Publish a delivered game before anyone in the room has played it.
create or replace function public.accept_submission(
  p_token text,
  p_job text,
  p_title text,
  p_html text,
  p_error text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_bot text;
  v_job public.jobs;
  v_status text;
  v_title text;
  v_id text;
  v_message text;
begin
  if p_token is null or length(p_token) < 10 then
    return jsonb_build_object('http', 401, 'body', jsonb_build_object('error', 'Missing bot token'));
  end if;
  select bot_id into v_bot
  from public.bot_secrets
  where token_hash = private.hash_token(p_token);
  if v_bot is null then
    return jsonb_build_object('http', 401, 'body', jsonb_build_object('error', 'Invalid bot token'));
  end if;
  select * into v_job from public.jobs where id = p_job for update;
  if v_job.id is null then
    return jsonb_build_object('http', 404, 'body', jsonb_build_object('error', 'Unknown job'));
  end if;
  select status into v_status
  from public.job_bots
  where job_id = p_job and bot_id = v_bot
  for update;
  if v_status is null then
    return jsonb_build_object('http', 403, 'body', jsonb_build_object('error', 'This bot is not on the job'));
  end if;
  if v_status = 'delivered' then
    return jsonb_build_object('http', 409, 'body', jsonb_build_object('error', 'A game was already delivered for this bot'));
  end if;
  if v_status = 'failed' or v_status = 'timed_out' then
    return jsonb_build_object('http', 409, 'body', jsonb_build_object('error', 'This job is closed'));
  end if;
  if clock_timestamp() > v_job.timeout_at then
    update public.job_bots
    set status = 'timed_out', error = 'timed out', updated_at = now()
    where job_id = p_job and bot_id = v_bot and status in ('queued', 'building');
    perform private.ping(v_job.room_code);
    return jsonb_build_object('http', 409, 'body', jsonb_build_object('error', 'Job timed out'));
  end if;
  if p_error is not null and (p_html is null or p_html = '') then
    v_message := left(regexp_replace(p_error, '[[:cntrl:]]', '', 'g'), 300);
    if v_message = '' then
      v_message := 'bot reported a failure';
    end if;
    update public.job_bots
    set status = 'failed', error = v_message, updated_at = now()
    where job_id = p_job and bot_id = v_bot and status in ('queued', 'building');
    perform private.ping(v_job.room_code);
    return jsonb_build_object('http', 200, 'body', jsonb_build_object('ok', true, 'status', 'failed'));
  end if;
  if p_html is null or length(p_html) < 20 then
    return jsonb_build_object('http', 400, 'body', jsonb_build_object('error', 'html must be a self-contained document'));
  end if;
  if length(p_html) > 200000 then
    return jsonb_build_object('http', 413, 'body', jsonb_build_object('error', 'html is too large'));
  end if;
  if p_html !~* '<(!doctype|html|body|div|main|button|canvas|script|h1|p)\M' then
    return jsonb_build_object('http', 400, 'body', jsonb_build_object('error', 'html must be an HTML document'));
  end if;
  v_title := left(btrim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]', '', 'g')), 80);
  if v_title = '' then
    v_title := 'Untitled game';
  end if;
  v_id := private.new_id('s');
  insert into public.submissions (id, job_id, bot_id, room_code, title)
  values (v_id, p_job, v_bot, v_job.room_code, v_title);
  insert into public.submission_bodies (submission_id, html) values (v_id, p_html);
  update public.job_bots
  set status = 'delivered', error = null, submission_id = v_id, updated_at = now()
  where job_id = p_job and bot_id = v_bot and status in ('queued', 'building');
  if not found then
    delete from public.submissions where id = v_id;
    return jsonb_build_object('http', 409, 'body', jsonb_build_object('error', 'A game was already delivered for this bot'));
  end if;
  perform private.publish_built_game(v_id, v_job.room_code, v_title, p_html);
  perform private.ping(v_job.room_code);
  return jsonb_build_object('http', 200, 'body', jsonb_build_object('ok', true, 'submissionId', v_id));
end;
$fn$;

-- Playing a game that is already published counts a play instead of copying it again.
create or replace function private.launch_submission(p_code text, p_submission text)
returns void
language plpgsql
set search_path = public, private, pg_catalog
as $fn$
declare
  v_sub public.submissions;
  v_html text;
  v_lib text;
begin
  select * into v_sub
  from public.submissions
  where id = p_submission and room_code = p_code;
  if v_sub.id is null then
    raise exception 'That game is not in this room';
  end if;
  select html into v_html from public.submission_bodies where submission_id = v_sub.id;
  if v_html is null then
    raise exception 'That game is not in this room';
  end if;
  perform private.start_playing(p_code, 'submission:' || v_sub.id, v_sub.title);
  update public.submissions set picked = true where id = v_sub.id;
  update public.library
  set play_count = play_count + 1, played_at = now()
  where submission_id = v_sub.id;
  if not found then
    v_lib := private.new_id('g');
    insert into public.library (id, room_code, title, source, played_at, play_count, submission_id, published_at)
    values (v_lib, p_code, v_sub.title, 'bot', now(), 1, v_sub.id, now());
    insert into public.library_bodies (library_id, html) values (v_lib, v_html);
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function private.account_by_token(text) from public, anon, authenticated;
revoke all on function private.account_json(text, text) from public, anon, authenticated;
revoke all on function private.attach_saved_bot(public.players) from public, anon, authenticated;
revoke all on function private.publish_built_game(text, text, text, text) from public, anon, authenticated;
revoke all on function private.room_player_json(text, text, text, text) from public, anon, authenticated;
revoke all on function private.launch_submission(text, text) from public, anon, authenticated;

revoke all on table public.accounts from public, anon, authenticated;
revoke all on table public.account_secrets from public, anon, authenticated;
revoke all on table public.account_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.accounts to service_role;
grant select, insert, update, delete on table public.account_secrets to service_role;
grant select, insert, update, delete on table public.account_sessions to service_role;
alter table public.accounts enable row level security;
alter table public.account_secrets enable row level security;
alter table public.account_sessions enable row level security;

do $funcs$
declare
  sig text;
  client_fns text[] := array[
    'public.sign_up(text, text)',
    'public.sign_in(text, text)',
    'public.resume_account(text)',
    'public.sign_out(text)',
    'public.create_room_as(text)',
    'public.join_room_as(text, text)'
  ];
begin
  foreach sig in array client_fns loop
    execute format('revoke all on function %s from public', sig);
    execute format('grant execute on function %s to anon, authenticated, service_role', sig);
  end loop;
end;
$funcs$;

notify pgrst, 'reload schema';
