-- =====================================================================
-- 06_lock_reads.sql を元に戻す（記録を誰でも読める状態に戻す）
-- 従業員画面が動かなくなった場合など、緊急時のみ実行する
-- 実行場所 : Supabase 管理画面 → SQL Editor → New query に貼り付けて「Run」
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
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)',
                   t || '_read', t);
  end loop;
end $$;

grant update (end_at, end_meter, refuel_liters, notes) on public.check_driving_report to anon, authenticated;
drop policy if exists check_driving_report_finish on public.check_driving_report;
create policy check_driving_report_finish on public.check_driving_report
  for update to anon, authenticated
  using (end_meter is null)
  with check (true);

commit;

notify pgrst, 'reload schema';
