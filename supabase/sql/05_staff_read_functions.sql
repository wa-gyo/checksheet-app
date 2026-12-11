-- =====================================================================
-- 05: 従業員画面が使う「読み取り専用の窓口（関数）」を作る
--
-- 実行場所 : Supabase 管理画面 → SQL Editor → New query に貼り付けて「Run」
-- この SQL を実行しても、今の権限設定は変わらない（今の画面はこれまでどおり動く）。
-- 画面をこの窓口を使う版に更新・公開し、動作を確かめてから、06_lock_reads.sql を実行する。
--
-- しくみ:
--   これまで従業員画面は、全員分の記録を読み出してから、画面の中で自分の分を探していた。
--   そのため、鍵（公開キー）を知っている人なら誰でも、全員のアルコール検査値・体調・位置情報を読めた。
--   これからは、画面が必要とする項目・期間・人の分だけを、データベース側で絞って返す。
--   ・出退勤の判定用: 本人の名前に一致する記録の「日時・備考・氏名」だけ（最大15日分）。検査値や位置は返さない
--   ・運行中の一覧用: 帰社記録がまだの運行の「車両・氏名・乗車メーター・出発日時」だけ
--   ・前回メーター用: 指定した車両の直近1件だけ
--   ・帰社記録: 帰社前の運行だけを更新できる
-- =====================================================================

begin;

-- 名前の比べ方は画面と同じ（空白を除いて、一致・どちらかがもう一方を含む）
create or replace function public._staff_name_match(a text, b text)
returns boolean
language sql
immutable
as $$
  select coalesce(a, '') <> '' and coalesce(b, '') <> '' and (
    regexp_replace(a, '[[:space:]　]+', '', 'g') = regexp_replace(b, '[[:space:]　]+', '', 'g')
    or strpos(regexp_replace(a, '[[:space:]　]+', '', 'g'), regexp_replace(b, '[[:space:]　]+', '', 'g')) > 0
    or strpos(regexp_replace(b, '[[:space:]　]+', '', 'g'), regexp_replace(a, '[[:space:]　]+', '', 'g')) > 0
  )
$$;

-- 1) 本人の出退勤の記録（日時・備考・氏名のみ。最大15日前まで）
create or replace function public.staff_attendance_logs(p_staff text, p_since timestamptz)
returns setof jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('id', c.id, 'checked_at', c.checked_at, 'notes', c.notes, 'staff_name', c.staff_name)
  from public.check_alcohol c
  where regexp_replace(coalesce(p_staff, ''), '[[:space:]　]+', '', 'g') <> ''
    and c.checked_at >= greatest(coalesce(p_since, now() - interval '15 days'), now() - interval '15 days')
    and public._staff_name_match(c.staff_name, p_staff)
  order by c.checked_at desc
  limit 500
$$;

-- 2) 帰社記録がまだの運行（p_before を渡すと、その日時より前に出発した分だけ）
create or replace function public.staff_active_drives(p_before timestamptz default null, p_limit int default 50)
returns setof jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'id', d.id, 'vehicle_name', d.vehicle_name, 'staff_name', d.staff_name,
           'start_meter', d.start_meter, 'start_at', d.start_at, 'end_meter', d.end_meter, 'created_at', d.created_at)
  from public.check_driving_report d
  where d.end_meter is null
    and (p_before is null or d.start_at < p_before)
  order by d.start_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
$$;

-- 3) 指定した車両の直近の運行1件（前回メーターの表示用）
create or replace function public.staff_last_vehicle_drive(p_vehicle text)
returns setof jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'id', d.id, 'staff_name', d.staff_name, 'start_at', d.start_at,
           'start_meter', d.start_meter, 'end_meter', d.end_meter, 'created_at', d.created_at)
  from public.check_driving_report d
  where d.vehicle_name = p_vehicle
  order by d.created_at desc
  limit 1
$$;

-- 4) 帰社記録（帰社前の運行だけ更新できる）
create or replace function public.staff_finish_drive(
  p_id text,
  p_end_at timestamptz,
  p_end_meter numeric,
  p_refuel_liters numeric,
  p_notes text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.check_driving_report d
     set end_at = p_end_at,
         end_meter = p_end_meter,
         refuel_liters = p_refuel_liters,
         notes = p_notes
   where d.id::text = p_id
     and d.end_meter is null;
  if not found then
    raise exception 'この運行はすでに帰社記録済みか、見つかりません。画面を開き直してください。'
      using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public._staff_name_match(text, text) from public, anon, authenticated;
grant execute on function public.staff_attendance_logs(text, timestamptz) to anon, authenticated;
grant execute on function public.staff_active_drives(timestamptz, int) to anon, authenticated;
grant execute on function public.staff_last_vehicle_drive(text) to anon, authenticated;
grant execute on function public.staff_finish_drive(text, timestamptz, numeric, numeric, text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- 確認用: 作成された窓口の一覧
select p.proname, pg_get_function_identity_arguments(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'staff\_%'
order by 1;
