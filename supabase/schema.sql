-- 句式大师 · 云端同步表
-- 在 Supabase 控制台 → SQL Editor 中粘贴本文件并运行一次即可。
-- 作用：创建一张 sync_data 表，存放每个登录用户的学习数据；
--       并通过 RLS（行级安全）保证「用户只能读写自己的那一行」。

create table if not exists public.sync_data (
  user_id    uuid        primary key references auth.users(id) on delete cascade,
  payload    text        not null,                       -- 学习数据（JSON 字符串）
  updated_at timestamptz not null default now()
);

-- 开启行级安全（默认拒绝一切，除非下面显式放行）
alter table public.sync_data enable row level security;

-- 登录用户只能操作 user_id 等于自己 auth.uid() 的行
drop policy if exists "users manage own sync_data" on public.sync_data;
create policy "users manage own sync_data"
  on public.sync_data
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
