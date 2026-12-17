-- ============================================================
-- オールスター感謝祭風 4択早押しクイズ Supabase 完全スキーマ
-- 新規構築時は Supabase Dashboard -> SQL Editor でそのまま実行してください
-- ============================================================

-- 1. ゲーム状態テーブル（常に id = 1 の1行のみを使用）
create table if not exists public.game_state (
  id integer primary key default 1 check (id = 1),
  event_title text not null default '忘年会オールスター感謝祭',
  status text not null default 'waiting'
    check (status in ('waiting', 'thinking', 'video_intro', 'closed', 'answercheck', 'answer_check', 'reveal', 'period_ranking', 'overall_ranking')),
  current_period integer not null default 1 check (current_period >= 1),
  current_question_number integer not null default 1 check (current_question_number >= 1),
  is_practice boolean not null default false,
  question_type text not null default 'normal' check (question_type in ('normal', 'video')),
  question_id uuid not null default gen_random_uuid(),
  question_title text not null default '',
  choice_a text not null default '',
  choice_b text not null default '',
  choice_c text not null default '',
  choice_d text not null default '',
  preset_correct_answer text check (preset_correct_answer in ('A', 'B', 'C', 'D')),
  media_url text,
  media_type text not null default 'none' check (media_type in ('none', 'image', 'video')),
  reveal_media_url text,
  reveal_media_type text not null default 'none' check (reveal_media_type in ('none', 'image', 'video')),
  thinking_duration_sec integer not null default 10 check (thinking_duration_sec between 3 and 120),
  thinking_started_at timestamptz,
  correct_choice text check (correct_choice in ('A', 'B', 'C', 'D')),
  revealed_rank integer not null default 11 check (revealed_rank between 1 and 11),
  updated_at timestamptz not null default now()
);

insert into public.game_state (id)
values (1)
on conflict (id) do nothing;

-- 2. 事前登録問題テーブル
create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  period integer not null check (period >= 1),
  question_number integer not null check (question_number >= 1),
  is_practice boolean not null default false,
  question_type text not null default 'normal' check (question_type in ('normal', 'video')),
  title text not null default '',
  choice_a text not null default '',
  choice_b text not null default '',
  choice_c text not null default '',
  choice_d text not null default '',
  correct_answer text check (correct_answer in ('A', 'B', 'C', 'D')),
  media_url text,
  media_type text not null default 'none' check (media_type in ('none', 'image', 'video')),
  reveal_media_url text,
  reveal_media_type text not null default 'none' check (reveal_media_type in ('none', 'image', 'video')),
  created_at timestamptz not null default now(),
  constraint unique_period_practice_question_number unique (period, is_practice, question_number)
);

create index if not exists idx_questions_period_number
  on public.questions (period, is_practice, question_number);

-- 3. 参加者テーブル
create table if not exists public.participants (
  id uuid primary key default gen_random_uuid(),
  nickname text not null check (char_length(trim(nickname)) between 1 and 24),
  client_token text unique not null,
  created_at timestamptz not null default now()
);

-- 4. 回答テーブル
create table if not exists public.answers (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants(id) on delete cascade,
  period integer not null check (period >= 1),
  question_id uuid not null,
  question_number integer not null check (question_number >= 1),
  is_practice boolean not null default false,
  choice text not null check (choice in ('A', 'B', 'C', 'D')),
  response_time_ms integer not null check (response_time_ms >= 0 and response_time_ms <= 600000),
  is_correct boolean,
  answered_at timestamptz not null default now(),
  constraint unique_participant_question unique (participant_id, question_id)
);

create index if not exists idx_answers_question_id on public.answers (question_id);
create index if not exists idx_answers_period on public.answers (period);
create index if not exists idx_answers_participant_period on public.answers (participant_id, period);

-- 4.5 サーバー基準時刻取得用 RPC（端末間の時計ズレ補正用）
create or replace function public.get_server_time()
returns timestamptz
language sql
stable
security definer
as $$
  select now();
$$;

-- 5. 正解判定を一括実行する RPC 関数
create or replace function public.judge_question_answers(
  p_question_id uuid,
  p_correct_choice text
)
returns void
language plpgsql
security definer
as $$
begin
  update public.game_state
  set
    status = 'reveal',
    correct_choice = p_correct_choice,
    updated_at = now()
  where id = 1;

  update public.answers
  set is_correct = (choice = p_correct_choice)
  where question_id = p_question_id;
end;
$$;

-- 6. リハーサル後のリセット用 RPC 関数（questions テーブルは保持）
create or replace function public.reset_quiz_data(p_clear_participants boolean default false)
returns void
language plpgsql
security definer
as $$
begin
  delete from public.answers where id is not null;
  if p_clear_participants then
    delete from public.participants where id is not null;
  end if;

  update public.game_state
  set
    status = 'waiting',
    current_period = 1,
    current_question_number = 1,
    is_practice = false,
    question_type = 'normal',
    question_id = gen_random_uuid(),
    question_title = '',
    choice_a = '',
    choice_b = '',
    choice_c = '',
    choice_d = '',
    preset_correct_answer = null,
    media_url = null,
    media_type = 'none',
    reveal_media_url = null,
    reveal_media_type = 'none',
    thinking_started_at = null,
    correct_choice = null,
    revealed_rank = 11,
    updated_at = now()
  where id = 1;
end;
$$;

-- 7. 権限付与（anon / authenticated）& RLS（忘年会向け・ログイン不要アクセス許可）
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.game_state to anon, authenticated;
grant select, insert, update, delete on table public.questions to anon, authenticated;
grant select, insert, update, delete on table public.participants to anon, authenticated;
grant select, insert, update, delete on table public.answers to anon, authenticated;
grant execute on function public.get_server_time() to anon, authenticated;
grant execute on function public.judge_question_answers(uuid, text) to anon, authenticated;
grant execute on function public.reset_quiz_data(boolean) to anon, authenticated;

alter table public.game_state enable row level security;
alter table public.questions enable row level security;
alter table public.participants enable row level security;
alter table public.answers enable row level security;

drop policy if exists "Allow public read game_state" on public.game_state;
create policy "Allow public read game_state"
  on public.game_state for select to anon, authenticated using (true);

drop policy if exists "Allow public insert game_state" on public.game_state;
create policy "Allow public insert game_state"
  on public.game_state for insert to anon, authenticated with check (true);

drop policy if exists "Allow public update game_state" on public.game_state;
create policy "Allow public update game_state"
  on public.game_state for update to anon, authenticated using (true) with check (true);

drop policy if exists "Allow public all questions" on public.questions;
create policy "Allow public all questions"
  on public.questions for all to anon, authenticated using (true) with check (true);

drop policy if exists "Allow public read participants" on public.participants;
create policy "Allow public read participants"
  on public.participants for select to anon, authenticated using (true);

drop policy if exists "Allow public insert participants" on public.participants;
create policy "Allow public insert participants"
  on public.participants for insert to anon, authenticated with check (true);

drop policy if exists "Allow public update participants" on public.participants;
create policy "Allow public update participants"
  on public.participants for update to anon, authenticated using (true) with check (true);

drop policy if exists "Allow public delete participants" on public.participants;
create policy "Allow public delete participants"
  on public.participants for delete to anon, authenticated using (true);

drop policy if exists "Allow public read answers" on public.answers;
create policy "Allow public read answers"
  on public.answers for select to anon, authenticated using (true);

drop policy if exists "Allow public insert answers" on public.answers;
create policy "Allow public insert answers"
  on public.answers for insert to anon, authenticated with check (true);

drop policy if exists "Allow public update answers" on public.answers;
create policy "Allow public update answers"
  on public.answers for update to anon, authenticated using (true) with check (true);

drop policy if exists "Allow public delete answers" on public.answers;
create policy "Allow public delete answers"
  on public.answers for delete to anon, authenticated using (true);

-- 8. Realtime Publication 有効化
alter publication supabase_realtime add table public.game_state;
alter publication supabase_realtime add table public.questions;
alter publication supabase_realtime add table public.participants;
alter publication supabase_realtime add table public.answers;

-- 9. Supabase Storage バケット作成 & RLS ポリシー（quiz-media）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'quiz-media',
  'quiz-media',
  true,
  52428800,
  array['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read quiz-media" on storage.objects;
create policy "Public read quiz-media"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'quiz-media');

drop policy if exists "Public upload quiz-media" on storage.objects;
create policy "Public upload quiz-media"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'quiz-media');

drop policy if exists "Public update quiz-media" on storage.objects;
create policy "Public update quiz-media"
  on storage.objects for update to anon, authenticated
  using (bucket_id = 'quiz-media')
  with check (bucket_id = 'quiz-media');

drop policy if exists "Public delete quiz-media" on storage.objects;
create policy "Public delete quiz-media"
  on storage.objects for delete to anon, authenticated
  using (bucket_id = 'quiz-media');
