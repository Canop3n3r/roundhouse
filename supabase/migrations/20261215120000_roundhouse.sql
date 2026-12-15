-- Roundhouse schema for the static client.
-- Anon may read room state. Anon cannot read or write webhook secrets,
-- submit tokens, or session hashes. Those tables have RLS enabled and no policies,
-- and their grants are revoked from anon and authenticated.
-- Mutations go through security definer functions that check a room session token.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to postgres, service_role;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.rooms (
  code text primary key,
  host_id text not null,
  idea text not null default '',
  mode text not null default 'lobby' check (mode in ('lobby', 'playing')),
  cumulative jsonb not null default '{}'::jsonb,
  match jsonb,
  active_game_key text,
  active_title text,
  last_result jsonb,
  created_at timestamptz not null default now()
);

create table public.players (
  id text primary key,
  room_code text not null references public.rooms (code) on delete cascade,
  nickname text not null,
  color text not null,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  connected boolean not null default false
);
create index players_room on public.players (room_code, joined_at);

create table public.player_secrets (
  player_id text primary key references public.players (id) on delete cascade,
  session_hash text not null unique,
  whisper_key text
);
comment on table public.player_secrets is
  'Session hashes and whisper keys. No anon grants, no RLS policies.';

create table public.messages (
  id bigint generated always as identity primary key,
  room_code text not null references public.rooms (code) on delete cascade,
  player_id text not null,
  nickname text not null,
  color text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index messages_room on public.messages (room_code, id);

create table public.bots (
  id text primary key,
  room_code text not null references public.rooms (code) on delete cascade,
  name text not null,
  created_by text not null,
  has_webhook boolean not null default false,
  created_at timestamptz not null default now()
);
create index bots_room on public.bots (room_code, created_at);

create table public.bot_secrets (
  bot_id text primary key references public.bots (id) on delete cascade,
  token text not null,
  token_hash text not null unique,
  webhook_url text,
  webhook_secret text
);
comment on table public.bot_secrets is
  'Submit tokens and webhook secrets. No anon grants, no RLS policies.';

create table public.jobs (
  id text primary key,
  room_code text not null references public.rooms (code) on delete cascade,
  idea text not null,
  background boolean not null default false,
  created_at timestamptz not null default now(),
  timeout_at timestamptz not null
);
create index jobs_room on public.jobs (room_code, created_at desc);

create table public.job_bots (
  job_id text not null references public.jobs (id) on delete cascade,
  bot_id text not null references public.bots (id) on delete cascade,
  room_code text not null,
  status text not null check (status in ('queued', 'building', 'delivered', 'failed', 'timed_out')),
  error text,
  submission_id text,
  updated_at timestamptz not null default now(),
  primary key (job_id, bot_id)
);
create index job_bots_room on public.job_bots (room_code, updated_at desc);

create table public.submissions (
  id text primary key,
  job_id text not null,
  bot_id text not null,
  room_code text not null,
  title text not null,
  created_at timestamptz not null default now(),
  picked boolean not null default false,
  unique (job_id, bot_id)
);
create index submissions_room on public.submissions (room_code, created_at desc);

create table public.submission_bodies (
  submission_id text primary key references public.submissions (id) on delete cascade,
  html text not null
);
comment on table public.submission_bodies is
  'Game HTML. Readable only through get_game_html. Not in the realtime publication.';

create table public.votes (
  submission_id text not null references public.submissions (id) on delete cascade,
  player_id text not null,
  room_code text not null,
  primary key (submission_id, player_id)
);
create index votes_room on public.votes (room_code);

create table public.library (
  id text primary key,
  room_code text,
  title text not null,
  source text not null check (source in ('builtin', 'bot')),
  builtin_key text unique,
  played_at timestamptz,
  play_count integer not null default 0
);
create index library_room on public.library (room_code, played_at desc);

create table public.library_bodies (
  library_id text primary key references public.library (id) on delete cascade,
  html text not null
);
comment on table public.library_bodies is
  'Saved game HTML. Readable only through get_game_html.';

create table public.kit_feed (
  id bigint generated always as identity primary key,
  room_code text not null,
  kind text not null check (kind in ('event', 'whisper')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index kit_feed_room on public.kit_feed (room_code, id);

insert into public.library (id, title, source, builtin_key, play_count)
values
  ('g_builtin_typing_race', 'Typing race', 'builtin', 'typing-race', 0),
  ('g_builtin_quick_draw', 'Quick draw', 'builtin', 'quick-draw', 0),
  ('g_builtin_buzzer', 'Buzzer', 'builtin', 'buzzer', 0);

-- ---------------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------------

create function private.hash_token(p_token text)
returns text
language sql
immutable
set search_path = extensions, pg_catalog
as $fn$
  select encode(extensions.digest(convert_to(coalesce(p_token, ''), 'UTF8'), 'sha256'), 'hex');
$fn$;

create function private.new_token()
returns text
language sql
volatile
set search_path = extensions, pg_catalog
as $fn$
  select 'rh_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
$fn$;

create function private.new_id(p_prefix text)
returns text
language sql
volatile
set search_path = extensions, pg_catalog
as $fn$
  select p_prefix || '_' || translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/=', '-_');
$fn$;

create function private.new_room_code()
returns text
language plpgsql
volatile
set search_path = extensions, pg_catalog
as $fn$
declare
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea := extensions.gen_random_bytes(5);
  code text := '';
  i int;
begin
  for i in 0..4 loop
    code := code || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  return code;
end;
$fn$;

create function private.clean_nick(p_raw text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $fn$
declare
  nick text;
begin
  nick := left(btrim(regexp_replace(coalesce(p_raw, ''), '[[:cntrl:]]', '', 'g')), 20);
  if nick = '' then
    raise exception 'Pick a nickname';
  end if;
  return nick;
end;
$fn$;

create function private.player_by_session(p_session text)
returns public.players
language plpgsql
stable
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v public.players;
begin
  select p.* into v
  from public.players p
  join public.player_secrets s on s.player_id = p.id
  where p_session is not null
    and length(p_session) >= 10
    and s.session_hash = private.hash_token(p_session);
  return v;
end;
$fn$;

create function private.require_player(p_session text, p_code text)
returns public.players
language plpgsql
stable
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v public.players;
begin
  v := private.player_by_session(p_session);
  if v.id is null or v.room_code <> upper(btrim(p_code)) then
    raise exception 'Join the room first';
  end if;
  return v;
end;
$fn$;

create function private.ping(p_code text)
returns void
language plpgsql
set search_path = public, pg_catalog
as $fn$
begin
  perform realtime.send(
    payload => jsonb_build_object('code', p_code),
    event => 'ping',
    topic => 'room:' || p_code,
    private => false
  );
exception
  when others then
    null;
end;
$fn$;

create function private.reassign_host(p_code text)
returns void
language plpgsql
set search_path = public, pg_catalog
as $fn$
declare
  v_host text;
  v_next text;
  v_host_connected boolean;
  v_seen timestamptz;
begin
  select host_id into v_host from public.rooms where code = p_code;
  select connected, last_seen into v_host_connected, v_seen from public.players where id = v_host;
  if coalesce(v_host_connected, false) and coalesce(v_seen, now()) > now() - interval '45 seconds' then
    return;
  end if;
  select id into v_next
  from public.players
  where room_code = p_code
    and connected
    and last_seen > now() - interval '45 seconds'
  order by joined_at
  limit 1;
  if v_next is null or v_next = v_host then
    return;
  end if;
  update public.rooms
  set host_id = v_next,
      match = case
        when match is null then null
        else jsonb_set(match, '{hostId}', to_jsonb(v_next))
      end
  where code = p_code;
end;
$fn$;

create function private.start_playing(p_code text, p_key text, p_title text)
returns void
language plpgsql
set search_path = public, pg_catalog
as $fn$
declare
  v_room public.rooms;
  v_match jsonb;
begin
  select * into v_room from public.rooms where code = p_code for update;
  if v_room.code is null then
    raise exception 'No room with that code';
  end if;
  if v_room.mode = 'playing' then
    raise exception 'A game is already running';
  end if;
  v_match := jsonb_build_object(
    'hostId', v_room.host_id,
    'version', 0,
    'state', '{}'::jsonb,
    'scores', '{}'::jsonb,
    'timer', null,
    'ended', false
  );
  update public.rooms
  set mode = 'playing',
      match = v_match,
      active_game_key = p_key,
      active_title = p_title
  where code = p_code;
end;
$fn$;

create function private.launch_submission(p_code text, p_submission text)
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
  v_lib := private.new_id('g');
  insert into public.library (id, room_code, title, source, played_at, play_count)
  values (v_lib, p_code, v_sub.title, 'bot', now(), 1);
  insert into public.library_bodies (library_id, html) values (v_lib, v_html);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Room RPCs (anon, session checked inside)
-- ---------------------------------------------------------------------------

create function public.create_room(p_nickname text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_code text;
  v_id text;
  v_token text;
  v_nick text;
  colors text[] := array[
    '#ff4d2e', '#e6b325', '#8fd18a', '#5ec8e6',
    '#c58bff', '#ff8fb8', '#f0a36b', '#d6f58a'
  ];
  i int;
begin
  v_nick := private.clean_nick(p_nickname);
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
  insert into public.players (id, room_code, nickname, color)
  values (v_id, v_code, v_nick, colors[1]);
  insert into public.player_secrets (player_id, session_hash)
  values (v_id, private.hash_token(v_token));
  return jsonb_build_object(
    'code', v_code,
    'hostId', v_id,
    'player', jsonb_build_object(
      'id', v_id,
      'nickname', v_nick,
      'color', colors[1],
      'sessionToken', v_token
    )
  );
end;
$fn$;

create function public.join_room(p_code text, p_nickname text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_code text := upper(btrim(p_code));
  v_room public.rooms;
  v_nick text;
  v_id text;
  v_token text;
  v_count int;
  colors text[] := array[
    '#ff4d2e', '#e6b325', '#8fd18a', '#5ec8e6',
    '#c58bff', '#ff8fb8', '#f0a36b', '#d6f58a'
  ];
begin
  select * into v_room from public.rooms where code = v_code;
  if v_room.code is null then
    raise exception 'No room with that code';
  end if;
  select count(*) into v_count from public.players where room_code = v_code;
  if v_count >= 8 then
    raise exception 'This room is full (8 players)';
  end if;
  v_nick := private.unique_nick(v_code, private.clean_nick(p_nickname));
  v_id := private.new_id('p');
  v_token := private.new_token();
  insert into public.players (id, room_code, nickname, color)
  values (v_id, v_code, v_nick, colors[(v_count % 8) + 1]);
  insert into public.player_secrets (player_id, session_hash)
  values (v_id, private.hash_token(v_token));
  perform private.ping(v_code);
  return jsonb_build_object(
    'code', v_code,
    'hostId', v_room.host_id,
    'player', jsonb_build_object(
      'id', v_id,
      'nickname', v_nick,
      'color', colors[(v_count % 8) + 1],
      'sessionToken', v_token
    )
  );
end;
$fn$;

create function private.unique_nick(p_code text, p_nick text)
returns text
language plpgsql
set search_path = public, pg_catalog
as $fn$
declare
  candidate text;
  n int;
begin
  if not exists (
    select 1 from public.players
    where room_code = p_code and lower(nickname) = lower(p_nick)
  ) then
    return p_nick;
  end if;
  for n in 2..29 loop
    candidate := left(p_nick, 17) || ' ' || n::text;
    if not exists (
      select 1 from public.players
      where room_code = p_code and lower(nickname) = lower(candidate)
    ) then
      return candidate;
    end if;
  end loop;
  raise exception 'Pick a different nickname';
end;
$fn$;

create function public.post_message(p_session text, p_code text, p_text text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_text text;
  v_recent int;
begin
  v_player := private.require_player(p_session, p_code);
  v_text := left(btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', '', 'g')), 500);
  if v_text = '' then
    return;
  end if;
  select count(*) into v_recent
  from public.messages
  where player_id = v_player.id and created_at > now() - interval '5 seconds';
  if v_recent >= 8 then
    raise exception 'Slow down a little';
  end if;
  insert into public.messages (room_code, player_id, nickname, color, body)
  values (v_player.room_code, v_player.id, v_player.nickname, v_player.color, v_text);
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.set_idea(p_session text, p_code text, p_text text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_text text;
begin
  v_player := private.require_player(p_session, p_code);
  v_text := left(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', '', 'g'), 1000);
  update public.rooms set idea = v_text where code = v_player.room_code;
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.set_connected(p_session text, p_code text, p_connected boolean)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
begin
  v_player := private.require_player(p_session, p_code);
  update public.players
  set connected = coalesce(p_connected, false), last_seen = now()
  where id = v_player.id;
  perform private.reassign_host(v_player.room_code);
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.heartbeat(p_session text, p_code text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_before text;
  v_after text;
begin
  v_player := private.require_player(p_session, p_code);
  update public.players set connected = true, last_seen = now() where id = v_player.id;
  select host_id into v_before from public.rooms where code = v_player.room_code;
  perform private.reassign_host(v_player.room_code);
  select host_id into v_after from public.rooms where code = v_player.room_code;
  if v_before is distinct from v_after then
    perform private.ping(v_player.room_code);
  end if;
end;
$fn$;

create function public.claim_host(p_session text, p_code text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
begin
  v_player := private.require_player(p_session, p_code);
  update public.players set connected = true, last_seen = now() where id = v_player.id;
  perform private.reassign_host(v_player.room_code);
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.set_whisper_key(p_session text, p_key text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
begin
  v_player := private.player_by_session(p_session);
  if v_player.id is null then
    raise exception 'Join the room first';
  end if;
  if p_key is null or length(p_key) < 16 or length(p_key) > 200 then
    raise exception 'bad whisper key';
  end if;
  update public.player_secrets set whisper_key = p_key where player_id = v_player.id;
end;
$fn$;

create function public.whisper_keys(p_session text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_host text;
  v_keys jsonb;
begin
  v_player := private.require_player(p_session, p_code);
  select host_id into v_host from public.rooms where code = v_player.room_code;
  if v_host <> v_player.id then
    raise exception 'only the host can read whisper keys';
  end if;
  select coalesce(jsonb_object_agg(s.player_id, s.whisper_key), '{}'::jsonb)
  into v_keys
  from public.player_secrets s
  join public.players p on p.id = s.player_id
  where p.room_code = v_player.room_code and s.whisper_key is not null;
  return v_keys;
end;
$fn$;

create function public.save_match(p_session text, p_code text, p_match jsonb)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_room public.rooms;
begin
  v_player := private.require_player(p_session, p_code);
  select * into v_room from public.rooms where code = v_player.room_code for update;
  if v_room.host_id <> v_player.id then
    raise exception 'only the host can set state';
  end if;
  if v_room.mode <> 'playing' then
    raise exception 'No game is running';
  end if;
  if p_match is null or jsonb_typeof(p_match) <> 'object' then
    raise exception 'bad match';
  end if;
  if octet_length(p_match::text) > 64000 then
    raise exception 'state is too large';
  end if;
  update public.rooms set match = p_match where code = v_room.code;
  perform private.ping(v_room.code);
end;
$fn$;

create function public.relay_effect(p_session text, p_code text, p_effect jsonb)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_room public.rooms;
  v_kind text;
  v_name text;
  v_at bigint;
begin
  v_player := private.require_player(p_session, p_code);
  select * into v_room from public.rooms where code = v_player.room_code;
  if v_room.host_id <> v_player.id then
    raise exception 'only the host can set state';
  end if;
  if v_room.mode <> 'playing' then
    raise exception 'No game is running';
  end if;
  if octet_length(coalesce(p_effect, '{}'::jsonb)::text) > 16000 then
    raise exception 'event is too large';
  end if;
  v_kind := p_effect->>'kind';
  v_name := p_effect->>'name';
  if v_name is null or v_name !~ '^[A-Za-z][A-Za-z0-9_-]{0,39}$' then
    raise exception 'bad event name';
  end if;
  if v_kind = 'event' then
    v_at := (extract(epoch from clock_timestamp()) * 1000)::bigint;
    insert into public.kit_feed (room_code, kind, payload)
    values (
      v_room.code,
      'event',
      jsonb_build_object(
        'from', p_effect->>'from',
        'name', v_name,
        'data', p_effect->'data',
        'at', v_at
      )
    );
  elsif v_kind = 'whisper' then
    if coalesce(p_effect->>'to', '') = '' or coalesce(p_effect->>'iv', '') = '' or coalesce(p_effect->>'ct', '') = '' then
      raise exception 'whisper needs a player';
    end if;
    insert into public.kit_feed (room_code, kind, payload)
    values (
      v_room.code,
      'whisper',
      jsonb_build_object(
        'from', p_effect->>'from',
        'to', p_effect->>'to',
        'name', v_name,
        'iv', p_effect->>'iv',
        'ct', p_effect->>'ct'
      )
    );
  else
    raise exception 'bad action';
  end if;
  perform private.ping(v_room.code);
end;
$fn$;

create function public.finish_round(p_session text, p_code text, p_note text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_room public.rooms;
  v_scores jsonb;
  v_next jsonb;
  v_note text;
  rec record;
begin
  v_player := private.require_player(p_session, p_code);
  select * into v_room from public.rooms where code = v_player.room_code for update;
  if v_room.mode <> 'playing' then
    return;
  end if;
  v_scores := coalesce(v_room.match->'scores', '{}'::jsonb);
  v_next := coalesce(v_room.cumulative, '{}'::jsonb);
  for rec in select key, value from jsonb_each(v_scores) loop
    begin
      v_next := jsonb_set(
        v_next,
        array[rec.key],
        to_jsonb(coalesce((v_next->>rec.key)::numeric, 0) + (rec.value #>> '{}')::numeric)
      );
    exception
      when others then
        null;
    end;
  end loop;
  v_note := left(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]', '', 'g'), 120);
  update public.rooms
  set mode = 'lobby',
      cumulative = v_next,
      match = null,
      active_game_key = null,
      active_title = null,
      last_result = jsonb_build_object(
        'scores', v_scores,
        'note', nullif(v_note, ''),
        'title', v_room.active_title
      )
  where code = v_room.code;
  perform private.ping(v_room.code);
end;
$fn$;

create function public.play_builtin(p_session text, p_code text, p_key text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_title text;
begin
  v_player := private.require_player(p_session, p_code);
  v_title := case p_key
    when 'typing-race' then 'Typing race'
    when 'quick-draw' then 'Quick draw'
    when 'buzzer' then 'Buzzer'
    else null
  end;
  if v_title is null then
    raise exception 'No such game';
  end if;
  perform private.start_playing(v_player.room_code, 'builtin:' || p_key, v_title);
  update public.library
  set play_count = play_count + 1, played_at = now()
  where builtin_key = p_key;
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.host_pick(p_session text, p_submission text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_sub public.submissions;
  v_host text;
begin
  select * into v_sub from public.submissions where id = p_submission;
  if v_sub.id is null then
    raise exception 'That game is not in this room';
  end if;
  v_player := private.require_player(p_session, v_sub.room_code);
  select host_id into v_host from public.rooms where code = v_sub.room_code;
  if v_host <> v_player.id then
    raise exception 'Only the host can start a bot game without a vote';
  end if;
  perform private.launch_submission(v_sub.room_code, v_sub.id);
  perform private.ping(v_sub.room_code);
end;
$fn$;

create function public.replay_library(p_session text, p_code text, p_library_id text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_row public.library;
begin
  v_player := private.require_player(p_session, p_code);
  select * into v_row from public.library where id = p_library_id;
  if v_row.id is null then
    raise exception 'That game is not in the library';
  end if;
  if v_row.builtin_key is not null then
    perform public.play_builtin(p_session, v_player.room_code, v_row.builtin_key);
    return;
  end if;
  perform private.start_playing(v_player.room_code, 'library:' || v_row.id, v_row.title);
  update public.library
  set play_count = play_count + 1, played_at = now()
  where id = v_row.id;
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.toggle_vote(p_session text, p_submission text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
  v_sub public.submissions;
  v_mode text;
  v_votes int;
  v_connected int;
begin
  select * into v_sub from public.submissions where id = p_submission;
  if v_sub.id is null then
    raise exception 'That game is not in this room';
  end if;
  v_player := private.require_player(p_session, v_sub.room_code);
  if exists (
    select 1 from public.votes
    where submission_id = v_sub.id and player_id = v_player.id
  ) then
    delete from public.votes
    where submission_id = v_sub.id and player_id = v_player.id;
  else
    insert into public.votes (submission_id, player_id, room_code)
    values (v_sub.id, v_player.id, v_sub.room_code);
  end if;
  select mode into v_mode from public.rooms where code = v_sub.room_code;
  select count(*) into v_votes from public.votes where submission_id = v_sub.id;
  select count(*) into v_connected
  from public.players
  where room_code = v_sub.room_code and connected;
  if v_mode = 'lobby' and v_connected > 0 and v_votes > v_connected / 2.0 then
    perform private.launch_submission(v_sub.room_code, v_sub.id);
  end if;
  perform private.ping(v_sub.room_code);
end;
$fn$;

create function public.sweep_timeouts()
returns integer
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_count int;
  v_code text;
begin
  with updated as (
    update public.job_bots jb
    set status = 'timed_out', error = 'timed out', updated_at = now()
    from public.jobs j
    where j.id = jb.job_id
      and jb.status in ('queued', 'building')
      and j.timeout_at <= now()
    returning jb.room_code
  )
  select count(*) into v_count from updated;
  delete from public.kit_feed where created_at < now() - interval '2 hours';
  for v_code in
    select distinct jb.room_code
    from public.job_bots jb
    join public.jobs j on j.id = jb.job_id
    where jb.status = 'timed_out' and jb.updated_at > now() - interval '5 seconds'
  loop
    perform private.ping(v_code);
  end loop;
  return coalesce(v_count, 0);
end;
$fn$;

create function public.get_game_html(p_kind text, p_id text)
returns text
language plpgsql
security definer
set search_path = public, pg_catalog
as $fn$
declare
  v_html text;
begin
  if p_kind = 'submission' then
    select html into v_html from public.submission_bodies where submission_id = p_id;
  elsif p_kind = 'library' then
    select html into v_html from public.library_bodies where library_id = p_id;
  else
    raise exception 'Not found';
  end if;
  if v_html is null then
    raise exception 'Not found';
  end if;
  return v_html;
end;
$fn$;

create function public.server_now()
returns bigint
language sql
stable
security definer
set search_path = pg_catalog
as $fn$
  select (extract(epoch from clock_timestamp()) * 1000)::bigint;
$fn$;

-- ---------------------------------------------------------------------------
-- Service-role RPCs used by edge functions
-- ---------------------------------------------------------------------------

create function public.player_for_session(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v public.players;
begin
  v := private.player_by_session(p_session);
  if v.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'id', v.id,
    'roomCode', v.room_code,
    'nickname', v.nickname,
    'color', v.color
  );
end;
$fn$;

create function public.mint_bot(p_session text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_player public.players;
  v_id text;
  v_token text;
  v_count int;
begin
  v_player := private.require_player(p_session, p_code);
  select b.id, s.token into v_id, v_token
  from public.bots b
  join public.bot_secrets s on s.bot_id = b.id
  where b.room_code = v_player.room_code
    and b.created_by = v_player.id
    and b.has_webhook = false
  order by b.created_at desc
  limit 1;
  if v_id is not null then
    return jsonb_build_object('botId', v_id, 'token', v_token, 'status', 'awaiting_webhook');
  end if;
  select count(*) into v_count from public.bots where room_code = v_player.room_code;
  if v_count >= 8 then
    raise exception 'This room already has 8 bots';
  end if;
  v_id := private.new_id('b');
  v_token := private.new_token();
  insert into public.bots (id, room_code, name, created_by)
  values (v_id, v_player.room_code, v_player.nickname || '''s bot', v_player.id);
  insert into public.bot_secrets (bot_id, token, token_hash)
  values (v_id, v_token, private.hash_token(v_token));
  perform private.ping(v_player.room_code);
  return jsonb_build_object('botId', v_id, 'token', v_token, 'status', 'awaiting_webhook');
end;
$fn$;

create function public.bot_prompt_token(p_session text, p_code text, p_bot text)
returns text
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_player public.players;
  v_token text;
begin
  v_player := private.require_player(p_session, p_code);
  select s.token into v_token
  from public.bots b
  join public.bot_secrets s on s.bot_id = b.id
  where b.id = p_bot and b.room_code = v_player.room_code and b.created_by = v_player.id;
  if v_token is null then
    raise exception 'No such bot';
  end if;
  return v_token;
end;
$fn$;

create function public.connect_bot(p_session text, p_code text, p_bot text, p_url text, p_secret text)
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
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.remove_bot(p_session text, p_code text, p_bot text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_player public.players;
begin
  v_player := private.require_player(p_session, p_code);
  delete from public.bots where id = p_bot and room_code = v_player.room_code;
  perform private.ping(v_player.room_code);
end;
$fn$;

create function public.open_job(
  p_room text,
  p_idea text,
  p_background boolean,
  p_bot_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_id text;
  v_timeout timestamptz;
  v_bot text;
begin
  if p_bot_ids is null or cardinality(p_bot_ids) = 0 then
    raise exception 'Connect a builder bot first, or play a built-in game';
  end if;
  v_id := private.new_id('j');
  v_timeout := now() + interval '180 seconds';
  insert into public.jobs (id, room_code, idea, background, timeout_at)
  values (v_id, p_room, left(p_idea, 1000), coalesce(p_background, false), v_timeout);
  foreach v_bot in array p_bot_ids loop
    insert into public.job_bots (job_id, bot_id, room_code, status)
    values (v_id, v_bot, p_room, 'queued');
  end loop;
  perform private.ping(p_room);
  return jsonb_build_object(
    'jobId', v_id,
    'timeoutAt', (extract(epoch from v_timeout) * 1000)::bigint
  );
end;
$fn$;

create function public.mark_job_bot(p_job text, p_bot text, p_status text, p_error text)
returns void
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $fn$
declare
  v_room text;
begin
  update public.job_bots
  set status = p_status,
      error = p_error,
      updated_at = now()
  where job_id = p_job
    and bot_id = p_bot
    and (
      (status = 'queued' and p_status in ('building', 'failed'))
      or (status in ('queued', 'building') and p_status = 'timed_out')
    )
  returning room_code into v_room;
  if v_room is not null then
    perform private.ping(v_room);
  end if;
end;
$fn$;

create function public.callback_context(p_token text, p_job text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, extensions, pg_catalog
as $fn$
declare
  v_bot text;
  v_job public.jobs;
  v_status text;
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
  select * into v_job from public.jobs where id = p_job;
  if v_job.id is null then
    return jsonb_build_object('http', 404, 'body', jsonb_build_object('error', 'Unknown job'));
  end if;
  select status into v_status
  from public.job_bots
  where job_id = p_job and bot_id = v_bot;
  return jsonb_build_object(
    'http', 200,
    'botId', v_bot,
    'roomCode', v_job.room_code,
    'linkStatus', v_status,
    'timeoutAt', (extract(epoch from v_job.timeout_at) * 1000)::bigint
  );
end;
$fn$;

create function public.accept_submission(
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
  perform private.ping(v_job.room_code);
  return jsonb_build_object('http', 200, 'body', jsonb_build_object('ok', true, 'submissionId', v_id));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Grants, RLS, realtime
-- ---------------------------------------------------------------------------

revoke all on function private.hash_token(text) from public, anon, authenticated;
revoke all on function private.new_token() from public, anon, authenticated;
revoke all on function private.new_id(text) from public, anon, authenticated;
revoke all on function private.new_room_code() from public, anon, authenticated;
revoke all on function private.clean_nick(text) from public, anon, authenticated;
revoke all on function private.player_by_session(text) from public, anon, authenticated;
revoke all on function private.require_player(text, text) from public, anon, authenticated;
revoke all on function private.ping(text) from public, anon, authenticated;
revoke all on function private.reassign_host(text) from public, anon, authenticated;
revoke all on function private.start_playing(text, text, text) from public, anon, authenticated;
revoke all on function private.launch_submission(text, text) from public, anon, authenticated;
revoke all on function private.unique_nick(text, text) from public, anon, authenticated;

do $grant$
declare
  t text;
  public_tables text[] := array[
    'rooms', 'players', 'messages', 'bots', 'jobs', 'job_bots',
    'submissions', 'votes', 'library', 'kit_feed'
  ];
  secret_tables text[] := array[
    'player_secrets', 'bot_secrets', 'submission_bodies', 'library_bodies'
  ];
begin
  foreach t in array public_tables loop
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for select to anon, authenticated using (true)',
      t || '_read',
      t
    );
    execute format('alter table public.%I replica identity full', t);
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
       and not exists (
         select 1 from pg_publication_tables
         where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
       ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
  foreach t in array secret_tables loop
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$grant$;

grant usage, select on all sequences in schema public to service_role;

do $funcs$
declare
  sig text;
  client_fns text[] := array[
    'public.create_room(text)',
    'public.join_room(text, text)',
    'public.post_message(text, text, text)',
    'public.set_idea(text, text, text)',
    'public.set_connected(text, text, boolean)',
    'public.heartbeat(text, text)',
    'public.claim_host(text, text)',
    'public.set_whisper_key(text, text)',
    'public.whisper_keys(text, text)',
    'public.save_match(text, text, jsonb)',
    'public.relay_effect(text, text, jsonb)',
    'public.finish_round(text, text, text)',
    'public.play_builtin(text, text, text)',
    'public.host_pick(text, text)',
    'public.replay_library(text, text, text)',
    'public.toggle_vote(text, text)',
    'public.sweep_timeouts()',
    'public.get_game_html(text, text)',
    'public.server_now()'
  ];
  staff_fns text[] := array[
    'public.player_for_session(text)',
    'public.mint_bot(text, text)',
    'public.bot_prompt_token(text, text, text)',
    'public.connect_bot(text, text, text, text, text)',
    'public.remove_bot(text, text, text)',
    'public.open_job(text, text, boolean, text[])',
    'public.mark_job_bot(text, text, text, text)',
    'public.callback_context(text, text)',
    'public.accept_submission(text, text, text, text, text)'
  ];
begin
  foreach sig in array client_fns loop
    execute format('revoke all on function %s from public', sig);
    execute format('grant execute on function %s to anon, authenticated, service_role', sig);
  end loop;
  foreach sig in array staff_fns loop
    execute format('revoke all on function %s from public, anon, authenticated', sig);
    execute format('grant execute on function %s to service_role', sig);
  end loop;
end;
$funcs$;

notify pgrst, 'reload schema';
