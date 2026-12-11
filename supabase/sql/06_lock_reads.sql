-- =====================================================================
-- 06: 記録の閲覧を管理者だけに絞る
--
-- 実行場所 : Supabase 管理画面 → SQL Editor → New query に貼り付けて「Run」
-- 実行の前に（必須）:
--   1) 05_staff_read_functions.sql を実行済みであること
--   2) 窓口を使う版の画面を公開し、出勤・退勤・出発・帰社が記録できることを確かめたこと
--      （古い画面のまま実行すると、出退勤の判定や運行中の一覧が表示されなくなる）
--   3) Authentication の設定で「新規登録を許可」を OFF にしてあること
--
-- これまで: 公開キーを知っている人なら誰でも、全員の記録（検査値・体調・位置情報など）を読めた。
--           帰社前の運行なら、誰でも直接書き換えられた。
-- これから: 記録を読めるのは管理者（app_admins に登録した人）だけ。
--           従業員画面は 05 の窓口を通して、必要な分だけを受け取る。記録の追加はこれまでどおり。
--
-- 元に戻す : 07_lock_reads_rollback.sql
-- =====================================================================

begin;

do $$
declare
  t text;
  tables text[] := array['check_alcohol','check_fish_processing','check_kowari_processing',
                         'check_temp_hygiene','check_temp_closing','check_receiving',
                         'check_driving_report'];
begin
  foreach t in array tables loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_app_admin())',
                   t || '_read', t);
  end loop;
end $$;

-- 帰社記録の直接更新をやめる（05 の staff_finish_drive を使う）
drop policy if exists check_driving_report_finish on public.check_driving_report;
revoke update (end_at, end_meter, refuel_liters, notes) on public.check_driving_report from anon;

commit;

notify pgrst, 'reload schema';

-- 確認用: 権限設定の一覧（*_read の roles が {authenticated} だけになっていれば成功）
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename like 'check\_%'
order by tablename, policyname;
