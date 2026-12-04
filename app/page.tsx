'use client';

import React, { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { checkGeofence, GEOFENCE_MODE, GEOFENCE_RADIUS_M } from '@/lib/geofence';
import GeoPermissionNotice from './GeoPermissionNotice';
import {
  FONT_SCALES,
  applyFontScale,
  clearFontScale,
  loadFontScale,
  saveFontScale,
  type FontScaleKey,
} from '@/lib/fontScale';
import {
  getBusinessRangeJST,
  getBusinessSlotForDate,
  getAttendanceState,
  decideStart,
  decideFinish,
  decideSettle,
  defaultSettleTime,
  toJstInputValue,
  OPEN_SHIFT_MAX_HOURS,
  type AttendanceLog,
} from '@/lib/attendance';

// 出勤時・退勤時それぞれの確認者選択肢定義
const CHECKER_OPTIONS_START = ['石川', '武藤', '五十嵐'];
const CHECKER_OPTIONS_FINISH = ['武藤', '長谷川'];

const VEHICLE_OPTIONS = ['ハイゼット 0539', 'ハイゼット 4076', 'ハイゼット 4000', 'ダイナ 3694', 'プロボックス 1475', 'ISUZU 4005', 'ISUZU 4004'];
const DESTINATION_OPTIONS = ['市内ルート', '田島方面', '喜多方方面', '新長沼店', '猪苗代方面', '只見方面'];
const DEFAULT_FLIGHT_OPTIONS = ['郡配', '東配', '丸水', 'N-丸和', 'N-キャリー', '村瀬エコライン'];
const KOWARI_ITEM_OPTIONS = ['干し貝柱', '筋子'];

// タブ順序定義
const TAB_ORDER: TabType[] = ['alcohol', 'drive', 'fish', 'kowari', 'closing', 'temp', 'receiving'];

// タブの表示名（タブ一覧と、フリック中に見える隣のタブの見出しで使う）
const TAB_ITEMS: { key: TabType; icon: string; name: string }[] = [
  { key: 'alcohol', icon: '📋', name: '基本チェック' },
  { key: 'drive', icon: '🚗', name: '運転日報' },
  { key: 'fish', icon: '🐟', name: '生魚加工' },
  { key: 'kowari', icon: '🔪', name: '小割加工' },
  { key: 'closing', icon: '🌙', name: '退勤前温度' },
  { key: 'temp', icon: '🌡️', name: '保管庫,売場管理' },
  { key: 'receiving', icon: '📦', name: '荷物受入' },
];

// 画面切り替えの動き（ミリ秒）
const SLIDE_MS = 260;
const SLIDE_GAP_PX = 16;
const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const getNowJST = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
};

const formatDisplayJST = (isoString: string) => {
  if (!isoString) return '';
  const d = new Date(isoString);
  const month = d.getMonth() + 1;
  const date = d.getDate();
  const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
  const day = dayNames[d.getDay()];
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${month}/${date}(${day}) ${hours}:${minutes}`;
};

type TabType = 'alcohol' | 'fish' | 'kowari' | 'temp' | 'receiving' | 'closing' | 'drive';

const normalizeTab = (raw: string | null): TabType => {
  if (!raw) return 'alcohol';
  if (raw === 'temp_hygiene' || raw === 'temp') return 'temp';
  if (raw === 'fish_processing' || raw === 'fish') return 'fish';
  if (raw === 'kowari_processing' || raw === 'kowari') return 'kowari';
  if (raw === 'alcohol' || raw === 'basic') return 'alcohol';
  if (raw === 'receiving') return 'receiving';
  if (raw === 'driving_report' || raw === 'drive') return 'drive';
  if (raw === 'temp_closing' || raw === 'closing') return 'closing';
  return 'alcohol';
};

const adjustTempValue = (current: string, delta: number, defaultBase: number): string => {
  const base = current !== '' ? parseInt(current, 10) : defaultBase;
  if (isNaN(base)) return String(defaultBase);
  return String(base + delta);
};

const isTempValid = (valStr: string, min: number, max: number): boolean => {
  if (valStr === '') return true;
  const n = parseInt(valStr, 10);
  return !isNaN(n) && n >= min && n <= max;
};

const isNameMatch = (nameA: string, nameB: string): boolean => {
  if (!nameA || !nameB) return false;
  const a = nameA.replace(/[\s ]+/g, '').trim();
  const b = nameB.replace(/[\s ]+/g, '').trim();
  return a === b || a.includes(b) || b.includes(a);
};

// 日時表示コンポーネント（type="button" を付与してフォームの誤送信を完全に防止）
function BigDateDisplay({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const [tempValue, setTempValue] = useState(value);

  useEffect(() => {
    setTempValue(value);
  }, [value]);

  const handleOpen = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setTempValue(value);
    setIsOpen(true);
  };

  const handleApply = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onChange(tempValue);
    setIsOpen(false);
  };

  const handleResetNow = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const now = getNowJST();
    setTempValue(now);
    onChange(now);
    setIsOpen(false);
  };

  const handleCloseModal = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsOpen(false);
  };

  return (
    <>
      <div className="bg-slate-900 border-2 border-slate-700 rounded-2xl p-3.5 flex flex-wrap justify-between items-center gap-2 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-2.5">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-black text-slate-300">記録日時</span>
            <span className="text-xs font-bold text-sky-200 bg-sky-950 px-2 py-0.5 rounded border border-sky-500">自動</span>
          </div>
          <span className="text-[1.625rem] sm:text-[1.875rem] font-black text-white tracking-tight font-mono leading-none">
            {formatDisplayJST(value)}
          </span>
        </div>
        <button
          type="button"
          onClick={handleOpen}
          className="min-h-[2.875rem] px-4 py-2 bg-blue-700 hover:bg-blue-600 active:bg-blue-800 border-2 border-blue-400 rounded-xl text-sm sm:text-base font-black text-white shadow-md flex items-center gap-1.5 shrink-0"
        >
          <span>🕒</span>
          <span>変更</span>
        </button>
      </div>

      {isOpen && (
        <div data-dialog className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center p-3 animate-fade-in backdrop-blur-sm" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 shadow-2xl border-4 border-blue-500 space-y-4 max-h-[92vh] overflow-y-auto text-white" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center border-b border-slate-700 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-2xl">🕒</span>
                <h3 className="text-lg font-black text-white">記録日時の変更</h3>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                className="text-slate-400 hover:text-white text-2xl font-black w-10 h-10 flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-bold text-slate-200">
                日付と時刻を選択してください
              </label>

              <input
                type="datetime-local"
                value={tempValue}
                onChange={(e) => setTempValue(e.target.value)}
                onKeyDown={(e) => {
                  // Enter は「この日時で決定する」と同じ（フォームは送信しない）
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleApply(e);
                }}
                className="w-full min-h-[3.5rem] py-2 px-3 border-2 border-slate-300 rounded-xl text-xl font-black bg-white text-slate-950 focus:border-blue-600 outline-none text-center shadow-inner"
              />

              <p className="text-xs text-slate-400 font-bold text-center">
                ※枠をタップすると時計・カレンダーが出ます
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={handleApply}
                className="w-full min-h-[3.25rem] py-2.5 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-black text-lg rounded-xl shadow-lg transition-all flex items-center justify-center"
              >
                この日時で決定する
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleResetNow}
                  className="min-h-[2.875rem] py-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 border-2 border-emerald-500 font-bold rounded-xl text-xs sm:text-sm flex items-center justify-center text-center leading-tight px-1"
                >
                  ⚡ 現在時刻に戻す
                </button>
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="min-h-[2.875rem] py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 border-2 border-slate-600 font-bold rounded-xl text-xs sm:text-sm flex items-center justify-center"
                >
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// 温度入力コンポーネント
function TempInputRow({
  label,
  target,
  value,
  onChange,
  base,
  min,
  max,
}: {
  label: string;
  target: string;
  value: string;
  onChange: (v: string) => void;
  base: number;
  min: number;
  max: number;
}) {
  const valid = isTempValid(value, min, max);

  return (
    <div className="border-t-2 border-slate-800 pt-4">
      <div className="flex flex-wrap justify-between items-baseline mb-2 gap-1.5">
        <label className="text-lg sm:text-xl font-black text-white leading-snug">
          {label} <span className="text-red-400 text-xl">*</span>
        </label>
        <span className="text-xs font-black text-sky-200 bg-sky-950 px-2.5 py-1 rounded-lg border border-sky-500">
          {target}
        </span>
      </div>

      <div className="grid grid-cols-4 gap-2 mb-2.5">
        <button
          type="button"
          onClick={() => onChange(String(base))}
          className="col-span-2 min-h-[3.125rem] py-2 px-2 bg-blue-700 hover:bg-blue-600 active:bg-blue-800 text-white font-black text-base sm:text-lg rounded-xl shadow border-2 border-blue-400 flex items-center justify-center gap-1 leading-tight"
        >
          <span>目安</span>
          <span>{base > 0 ? `+${base}` : base}℃</span>
        </button>
        <button
          type="button"
          onClick={() => onChange(adjustTempValue(value, -1, base))}
          className="min-h-[3.125rem] py-2 px-1 bg-blue-900/80 hover:bg-blue-800 active:bg-blue-950 text-white font-black text-base rounded-xl border-2 border-blue-500 flex items-center justify-center gap-0.5 shadow-sm"
          title="温度を下げる（冷やす）"
        >
          <span className="text-xl text-sky-300 font-black">↓</span>
          <span>-1℃</span>
        </button>
        <button
          type="button"
          onClick={() => onChange(adjustTempValue(value, +1, base))}
          className="min-h-[3.125rem] py-2 px-1 bg-blue-900/80 hover:bg-blue-800 active:bg-blue-950 text-white font-black text-base rounded-xl border-2 border-blue-500 flex items-center justify-center gap-0.5 shadow-sm"
          title="温度を上げる（暖める）"
        >
          <span className="text-xl text-sky-300 font-black">↑</span>
          <span>+1℃</span>
        </button>
      </div>

      <div className="relative">
        <input
          type="number"
          step="1"
          inputMode="numeric"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`w-full min-h-[3.875rem] py-2 text-3xl font-black px-4 pr-16 border-2 rounded-xl transition-colors font-mono ${
            !valid
              ? 'border-red-500 bg-red-100 text-red-950'
              : 'border-slate-300 bg-white text-slate-950 focus:border-blue-600'
          }`}
        />
        <div className="absolute right-3.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
          {value !== '' && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="text-xs bg-slate-300 hover:bg-slate-400 text-slate-800 rounded-full w-7 h-7 flex items-center justify-center font-black"
              title="クリア"
            >
              ✕
            </button>
          )}
          <span className="text-slate-500 text-2xl font-black">℃</span>
        </div>
      </div>

      {!valid && (
        <p className="text-xs text-red-400 font-black mt-1 px-1 leading-tight">
          ⚠️ 入力値が正常範囲（{min}℃ 〜 {max}℃）を超えています。数値をご確認ください。
        </p>
      )}
    </div>
  );
}

function ChecksheetForm() {
  const searchParams = useSearchParams();
  const initialParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<TabType>(() => normalizeTab(initialParam));
  const [submitting, setSubmitting] = useState(false);
  const [geoChecking, setGeoChecking] = useState(false);
  // 文字サイズ（端末ごとに記憶）
  const [fontScale, setFontScale] = useState<FontScaleKey>(() =>
    typeof window === 'undefined' ? 'standard' : loadFontScale()
  );
  const [fontPanelOpen, setFontPanelOpen] = useState(false);
  // 送信時に位置情報が「許可しない」だった（許可状態を取得できない端末向けの案内表示用）
  const [geoDenied, setGeoDenied] = useState(false);
  // 送信前の確認中（通信待ち）も二重送信を防ぐ
  const [prechecking, setPrechecking] = useState(false);
  const submitLockRef = useRef(false);
  // 記録日時を手動で変更した項目（変更していない項目は現在時刻に自動で追従させる）
  const manualDateRef = useRef<Record<string, boolean>>({});
  const settlingRef = useRef(false);
  const actionLockRef = useRef(false);
  const [isCooldown, setIsCooldown] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [dialogError, setDialogError] = useState('');

  // モーションスワイプ用 State / Ref
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const isHorizontalSwipe = useRef<boolean | null>(null);
  // 直近の指の位置と時刻（指を離す直前の速さで「払った」かを判定する）
  const touchTrail = useRef<{ x: number; t: number }[]>([]);
  // タブ切り替えの動き: 記入部分の要素・動きの有無・切り替え中フラグ
  const sliderRef = useRef<HTMLDivElement>(null);
  const [slideAnimating, setSlideAnimating] = useState(false);
  const [slideOpacity, setSlideOpacity] = useState(1);
  const slideBusyRef = useRef(false);

  // 送信後シンプルアラート用ステート
  const [fullscreenAlert, setFullscreenAlert] = useState<{
    type: 'drive_start' | 'alcohol_start';
  } | null>(null);

  const [notesRequiredAlert, setNotesRequiredAlert] = useState<{
    sectionName: string;
    badItemsText: string;
  } | null>(null);

  // 基本チェック 重複送信防止シンプルアラート用ステート
  const [duplicateAlcoholAlert, setDuplicateAlcoholAlert] = useState<{
    isStart: boolean;
  } | null>(null);

  // 運行中のまま退勤しようとした際の物理ブロックアラート用ステート
  const [drivePendingAlert, setDrivePendingAlert] = useState<{
    vehicleName: string;
    driveId: string;
  } | null>(null);

  // 帰社時：走行距離200km超えの確認モーダル用ステート
  const [distanceConfirmAlert, setDistanceConfirmAlert] = useState<{
    calculatedDistance: string;
  } | null>(null);

  // 出発時：前回最終記録から200km以上空いている場合の確認モーダル用ステート
  const [startMeterGapConfirmAlert, setStartMeterGapConfirmAlert] = useState<{
    gapDistance: string;
    lastMeter: number;
    currentMeter: number;
  } | null>(null);

  // 前回出勤日の未精算ブロック用ステート
  const [unsettledAlert, setUnsettledAlert] = useState<{
    type: 'drive' | 'alcohol';
    message: string;
    targetVehicle?: string;
    targetDriveId?: string;
    unsettledDateLabel?: string;
    defaultSettleJst?: string;
    settleStartId?: string;
    settleStartIso?: string;
  } | null>(null);

  // 車両選択時に前回の帰社記録が未完了だった場合の柔らかめなアラート用ステート
  const [vehicleUnfinishedAlert, setVehicleUnfinishedAlert] = useState<{
    vehicleName: string;
    staffName: string;
    startAt: string;
    driveId: string;
  } | null>(null);

  // 運転日報（出発時）選択時に、当日の出勤時アルコールチェックが未実施の場合のアラート用ステート
  const [missingStartAlcoholAlert, setMissingStartAlcoholAlert] = useState(false);

  // 基本チェック（退勤時）選択・送信時に、当日の出勤時チェックが未実施の場合のハードブロック用ステート
  const [missingStartForFinishAlert, setMissingStartForFinishAlert] = useState(false);

  // 確認者が退勤済み、または退勤時に未出勤の場合のシンプル確認モーダル用ステート
  const [checkerAttendanceAlert, setCheckerAttendanceAlert] = useState<{
    checkerName: string;
    statusType: 'not_started' | 'already_finished';
  } | null>(null);

  // 例外考慮：前回出勤日の退勤忘れを精算入力中かどうかのフラグと対象日付ラベル
  const [isSettlingPastAlcohol, setIsSettlingPastAlcohol] = useState(false);
  const [settlingDateLabel, setSettlingDateLabel] = useState('');
  const [settlingDefaultJst, setSettlingDefaultJst] = useState('');
  // 後日入力（退勤忘れ）の対象となる出勤記録
  const [settlingStartId, setSettlingStartId] = useState('');
  const [settlingStartIso, setSettlingStartIso] = useState('');

  const [staffName, setStaffName] = useState('');
  const [staffHistory, setStaffHistory] = useState<string[]>([]);

  // 1. 基本チェック
  const [alcoholMode, setAlcoholMode] = useState<'start' | 'finish'>('start');
  const [alcoholDate, setAlcoholDate] = useState(getNowJST());
  const [basicHealthStatus, setBasicHealthStatus] = useState<'良' | '否' | ''>('');
  const [handHygieneStatus, setHandHygieneStatus] = useState<'良' | '否' | ''>('');
  const [checkerType, setCheckerType] = useState(CHECKER_OPTIONS_START[0] || '石川');
  const [customChecker, setCustomChecker] = useState('');
  const [alcoholVal, setAlcoholVal] = useState('');
  const [alcoholNotes, setAlcoholNotes] = useState('');

  // 2. 生魚加工
  const [fishDate, setFishDate] = useState(getNowJST());
  const [healthStatus, setHealthStatus] = useState<'良' | '否' | ''>('');
  const [handWashing, setHandWashing] = useState<'実施済み' | '未実施' | ''>('');
  const [productCheck, setProductCheck] = useState<'よい' | 'わるい' | ''>('');
  const [fishWashing, setFishWashing] = useState<'よい' | 'わるい' | ''>('');
  const [workTemp, setWorkTemp] = useState<'よい' | 'わるい' | ''>('');
  const [facilityHygiene, setFacilityHygiene] = useState<'よい' | 'わるい' | ''>('');
  const [toolsHygiene, setToolsHygiene] = useState<'よい' | 'わるい' | ''>('');
  const [fishNotes, setFishNotes] = useState('');

  // 3. 小割加工
  const [kowariDate, setKowariDate] = useState(getNowJST());
  const [kowariItemType, setKowariItemType] = useState(KOWARI_ITEM_OPTIONS[0] || '干し貝柱');
  const [customKowariItem, setCustomKowariItem] = useState('');
  const [kowariHealthStatus, setKowariHealthStatus] = useState<'良' | '否' | ''>('');
  const [kowariHandHygiene, setKowariHandHygiene] = useState<'実施済み' | '未実施' | ''>('');
  const [kowariWorkTemp, setKowariWorkTemp] = useState<'よい' | 'わるい' | ''>('');
  const [kowariFacilityHygiene, setKowariFacilityHygiene] = useState<'よい' | 'わるい' | ''>('');
  const [kowariToolsHygiene, setKowariToolsHygiene] = useState<'よい' | 'わるい' | ''>('');
  const [kowariLabelCheck, setKowariLabelCheck] = useState<'よい' | 'わるい' | ''>('');
  const [kowariNotes, setKowariNotes] = useState('');

  // 4. 荷物受入
  const [receivingDate, setReceivingDate] = useState(getNowJST());
  const [flightOptions, setFlightOptions] = useState<string[]>(DEFAULT_FLIGHT_OPTIONS);
  const [selectedFlight, setSelectedFlight] = useState(DEFAULT_FLIGHT_OPTIONS[0] || '郡配');
  const [customFlight, setCustomFlight] = useState('');
  const [pkgStatus, setPkgStatus] = useState<'よい' | 'わるい' | ''>('');
  const [freshnessStatus, setFreshnessStatus] = useState<'よい' | 'わるい' | ''>('');
  const [transitTempStatus, setTransitTempStatus] = useState<'よい' | 'わるい' | ''>('');
  const [receivingNotes, setReceivingNotes] = useState('');

  // 5. 保管庫,売場管理
  const [tempDate, setTempDate] = useState(getNowJST());
  const [mainFreezerTemp, setMainFreezerTemp] = useState('');
  const [room2Temp, setRoom2Temp] = useState('');
  const [fishStorageTemp, setFishStorageTemp] = useState('');
  const [constantFloorTemp, setConstantFloorTemp] = useState('');
  const [floorTemp, setFloorTemp] = useState('');
  const [storageHygieneStatus, setStorageHygieneStatus] = useState<'よい' | 'わるい' | ''>('');
  const [processingZoneStatus, setProcessingZoneStatus] = useState<'よい' | 'わるい' | ''>('');
  const [floorHygieneStatus, setFloorHygieneStatus] = useState<'よい' | 'わるい' | ''>('');
  const [pestEvidence, setPestEvidence] = useState<'気になる所見なし' | '問題発生' | ''>('');
  const [tempNotes, setTempNotes] = useState('');

  // 6. 退勤前温度
  const [closingDate, setClosingDate] = useState(getNowJST());
  const [closingMainTemp, setClosingMainTemp] = useState('');
  const [closingRoom2Temp, setClosingRoom2Temp] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  // 7. 運転日報
  const [driveMode, setDriveMode] = useState<'start' | 'finish'>('start');
  const [vehicle, setVehicle] = useState(VEHICLE_OPTIONS[0] || '');
  const [customVehicle, setCustomVehicle] = useState('');
  const [destination, setDestination] = useState(DESTINATION_OPTIONS[0] || '');
  const [customDestination, setCustomDestination] = useState('');
  const [passenger, setPassenger] = useState('');
  const [driveStart, setDriveStart] = useState(getNowJST());
  const [startMeter, setStartMeter] = useState('');
  const [lastRecordedMeter, setLastRecordedMeter] = useState<number | null>(null);
  const [fetchingLastMeter, setFetchingLastMeter] = useState(false);

  const [activeDrives, setActiveDrives] = useState<any[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState('');
  const [driveEnd, setDriveEnd] = useState(getNowJST());
  const [endMeter, setEndMeter] = useState('');
  const [refuelLiters, setRefuelLiters] = useState('');
  const [driveNotes, setDriveNotes] = useState('');

  // 内部的な出勤・退勤モードのセット処理
  const applyAlcoholModeInternal = (mode: 'start' | 'finish') => {
    setAlcoholMode(mode);
    setCustomChecker('');
    if (mode === 'finish') {
      setCheckerType('武藤');
    } else {
      setCheckerType('石川');
    }
  };

  // 記録日時の「変更」ボタンから時刻を変えたら、その項目は自動追従を止める（「現在時刻」を選んだ場合は追従を続ける）
  const manualDate = (key: string, setter: (v: string) => void) => (v: string) => {
    manualDateRef.current[key] = v !== getNowJST();
    setter(v);
  };

  useEffect(() => {
    settlingRef.current = isSettlingPastAlcohol;
  }, [isSettlingPastAlcohol]);

  // 文字サイズを画面全体に反映（管理画面など他の画面へ移ったら元に戻す）
  useEffect(() => {
    applyFontScale(fontScale);
    return () => clearFontScale();
  }, [fontScale]);

  const chooseFontScale = (key: FontScaleKey) => {
    setFontScale(key);
    saveFontScale(key);
  };

  // 「自動」の記録日時を現在時刻に追従させる（ページを開いたままでも、送信時の時刻で記録されるように）
  useEffect(() => {
    const refresh = () => {
      const now = getNowJST();
      const m = manualDateRef.current;
      if (!m.alcohol && !settlingRef.current) setAlcoholDate(now);
      if (!m.fish) setFishDate(now);
      if (!m.kowari) setKowariDate(now);
      if (!m.temp) setTempDate(now);
      if (!m.closing) setClosingDate(now);
      if (!m.receiving) setReceivingDate(now);
      if (!m.driveStart) setDriveStart(now);
      if (!m.driveEnd) setDriveEnd(now);
    };
    const timer = setInterval(refresh, 15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // 後日入力（退勤忘れの精算）モードを終了する
  const resetSettling = () => {
    setIsSettlingPastAlcohol(false);
    setSettlingDateLabel('');
    setSettlingDefaultJst('');
    setSettlingStartId('');
    setSettlingStartIso('');
    setAlcoholDate(getNowJST());
  };

  // 本人の直近14日分の出勤・退勤記録から現在の状態を取得（通信失敗時は null）
  const fetchMyAttendanceState = async (cleanStaff: string) => {
    const lookback = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('check_alcohol')
      .select('id, checked_at, notes, staff_name')
      .gte('checked_at', lookback)
      .order('checked_at', { ascending: false });
    if (error || !data) return null;
    const mine = (data as AttendanceLog[]).filter((r) => isNameMatch(r.staff_name || '', cleanStaff));
    return getAttendanceState(mine);
  };

  // 退勤忘れの案内（後日入力へ誘導）
  const showUnsettledAlcohol = (start: AttendanceLog) => {
    const slot = getBusinessSlotForDate(start.checked_at);
    setUnsettledAlert({
      type: 'alcohol',
      message: `${formatDisplayJST(start.checked_at)} の出勤に対する【退勤時の記録】がありません！`,
      unsettledDateLabel: slot.dateLabel,
      defaultSettleJst: toJstInputValue(defaultSettleTime(start.checked_at)),
      settleStartId: start.id,
      settleStartIso: start.checked_at,
    });
  };

  const handleSwitchAlcoholMode = async (mode: 'start' | 'finish') => {
    if (mode === 'start') {
      if (isSettlingPastAlcohol) {
        resetSettling();
      }
      applyAlcoholModeInternal('start');
      return;
    }

    if (!isSettlingPastAlcohol && staffName.trim()) {
      const clean = staffName.replace(/[\s ]+/g, '').trim();
      try {
        const state = await fetchMyAttendanceState(clean);
        if (state) {
          const decision = decideFinish(state);
          if (decision.kind === 'duplicate') {
            applyAlcoholModeInternal('start');
            setDuplicateAlcoholAlert({ isStart: false });
            return;
          }
          if (decision.kind === 'missing_start') {
            applyAlcoholModeInternal('start');
            setMissingStartForFinishAlert(true);
            return;
          }
        }
      } catch (e) {
        console.error('Failed to verify start alcohol on switch:', e);
      }
    }

    applyAlcoholModeInternal('finish');
  };

  // スマートアシスト（※ユーザーが入力に集中できるよう、タブ切替時等の意図しない自動モード上書きを抑制）
  useEffect(() => {
    if (activeTab !== 'alcohol') return;
    if (isSettlingPastAlcohol) return;

    const clean = staffName.replace(/[\s ]+/g, '').trim();
    if (!clean) {
      return;
    }

    let isCancelled = false;
    const autoDetectAlcoholMode = async () => {
      try {
        const state = await fetchMyAttendanceState(clean);
        if (isCancelled || !state || !state.openStart) return;

        // 退勤していない出勤が直近 OPEN_SHIFT_MAX_HOURS 時間以内にあれば「退勤時」に切り替える
        const hoursSince = (Date.now() - new Date(state.openStart.checked_at).getTime()) / (60 * 60 * 1000);
        if (hoursSince <= OPEN_SHIFT_MAX_HOURS) {
          applyAlcoholModeInternal('finish');
        }
      } catch (e) {
        console.error('Auto detect alcohol mode error:', e);
      }
    };

    const timer = setTimeout(autoDetectAlcoholMode, 200);
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [staffName, activeTab, isSettlingPastAlcohol]);

  const changeTab = (tab: TabType) => {
    setActiveTab(tab);
    setSuccessMsg('');
    setDialogError('');
    setDragOffset(0);
    setIsDragging(false);
    const btn = document.getElementById(`tab-btn-${tab}`);
    if (btn) {
      btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  };

  // 切り替え後、記入部分の先頭が画面より上に隠れていたら見える位置まで戻す
  const revealSlider = () => {
    const el = sliderRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (top < 0) window.scrollBy({ top: top - 12 });
  };

  // 隣のタブへ「滑り込む」ように切り替える（フリックで指を離した後）
  const slideToTab = (target: TabType, direction: 1 | -1) => {
    const width = sliderRef.current?.offsetWidth || window.innerWidth;
    if (prefersReducedMotion()) {
      changeTab(target);
      return;
    }
    slideBusyRef.current = true;
    setSlideAnimating(true);
    // 今の画面を端まで送り出す（隣のタブの見出しが元の位置に来る）
    setDragOffset(-direction * (width + SLIDE_GAP_PX));
    window.setTimeout(() => {
      // 動きを止めて中身を差し替え、元の位置に置く
      setSlideAnimating(false);
      changeTab(target);
      revealSlider();
      window.setTimeout(() => {
        slideBusyRef.current = false;
      }, 50);
    }, SLIDE_MS);
  };

  // タブを押して切り替えたときも、進む方向から新しい画面が滑り込む
  const selectTab = (target: TabType) => {
    if (target === activeTab || slideBusyRef.current) return;
    const direction = TAB_ORDER.indexOf(target) > TAB_ORDER.indexOf(activeTab) ? 1 : -1;
    changeTab(target);
    if (prefersReducedMotion()) return;
    const width = sliderRef.current?.offsetWidth || window.innerWidth;
    setSlideAnimating(false);
    setDragOffset(direction * width * 0.35);
    setSlideOpacity(0.3);
    // 次の描画で元の位置へ動かす
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setSlideAnimating(true);
        setDragOffset(0);
        setSlideOpacity(1);
        window.setTimeout(() => setSlideAnimating(false), SLIDE_MS);
      })
    );
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (
      slideBusyRef.current ||
      fullscreenAlert ||
      notesRequiredAlert ||
      duplicateAlcoholAlert ||
      drivePendingAlert ||
      distanceConfirmAlert ||
      startMeterGapConfirmAlert ||
      unsettledAlert ||
      vehicleUnfinishedAlert ||
      missingStartAlcoholAlert ||
      missingStartForFinishAlert ||
      checkerAttendanceAlert
    )
      return;
    // 時刻の変更画面などのダイアログ上では切り替えない
    if ((e.target as HTMLElement).closest?.('[data-dialog]')) return;
    const touch = e.touches[0];
    touchStartX.current = touch.clientX;
    touchStartY.current = touch.clientY;
    touchTrail.current = [{ x: 0, t: Date.now() }];
    isHorizontalSwipe.current = null;
    setSlideAnimating(false);
    setIsDragging(true);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const touch = e.touches[0];
    const diffX = touch.clientX - touchStartX.current;
    const diffY = touch.clientY - touchStartY.current;

    if (isHorizontalSwipe.current === null) {
      if (Math.abs(diffX) > 10 || Math.abs(diffY) > 10) {
        isHorizontalSwipe.current = Math.abs(diffX) > Math.abs(diffY);
      }
    }

    if (!isHorizontalSwipe.current) return;

    touchTrail.current.push({ x: diffX, t: Date.now() });
    if (touchTrail.current.length > 8) touchTrail.current.shift();

    const currentIndex = TAB_ORDER.indexOf(activeTab);
    const isAtFirst = currentIndex === 0 && diffX > 0;
    const isAtLast = currentIndex === TAB_ORDER.length - 1 && diffX < 0;

    // 指にぴったり付いて動く（最初・最後のタブでは、それ以上進めないことが分かるように重くする）
    setDragOffset(isAtFirst || isAtLast ? diffX * 0.25 : diffX);
  };

  const handleTouchEnd = () => {
    if (!isDragging) return;
    setIsDragging(false);
    const wasHorizontal = isHorizontalSwipe.current;
    touchStartX.current = null;
    touchStartY.current = null;
    isHorizontalSwipe.current = null;

    if (!wasHorizontal) {
      setDragOffset(0);
      return;
    }

    const currentIndex = TAB_ORDER.indexOf(activeTab);
    const width = sliderRef.current?.offsetWidth || window.innerWidth;
    // 指を離す直前およそ0.1秒間の速さ（px/ms）
    const trail = touchTrail.current;
    const last = trail[trail.length - 1];
    const ref = [...trail].reverse().find((p) => last.t - p.t >= 100) || trail[0];
    const velocity = last && ref && last.t > ref.t ? Math.abs(last.x - ref.x) / (last.t - ref.t) : 0;
    // 指を離した位置（画面の描画を待たずに、最後に記録した指の位置で判定する）
    const dx = last ? last.x : dragOffset;
    // 画面幅の1/4以上動かした、または軽く払った（50px以上・秒速300px以上）ら切り替える
    const committed = Math.abs(dx) > Math.min(width * 0.25, 110) || (velocity > 0.3 && Math.abs(dx) > 50);

    if (committed && dx < 0 && currentIndex < TAB_ORDER.length - 1) {
      slideToTab(TAB_ORDER[currentIndex + 1], 1);
    } else if (committed && dx > 0 && currentIndex > 0) {
      slideToTab(TAB_ORDER[currentIndex - 1], -1);
    } else {
      // 払いが足りなければ元の位置へ戻る
      setSlideAnimating(true);
      setDragOffset(0);
      window.setTimeout(() => setSlideAnimating(false), SLIDE_MS);
    }
  };

  useEffect(() => {
    const rawParam = searchParams.get('tab') || new URLSearchParams(window.location.search).get('tab');
    if (rawParam) {
      setActiveTab(normalizeTab(rawParam));
    }
  }, [searchParams]);

  useEffect(() => {
    const now = getNowJST();
    manualDateRef.current = {};
    if (activeTab === 'alcohol') {
      if (!isSettlingPastAlcohol) {
        setAlcoholDate(now);
      }
    } else if (activeTab === 'receiving') {
      setReceivingDate(now);
    } else if (activeTab === 'fish') {
      setFishDate(now);
    } else if (activeTab === 'kowari') {
      setKowariDate(now);
    } else if (activeTab === 'temp') {
      setTempDate(now);
    } else if (activeTab === 'closing') {
      setClosingDate(now);
    } else if (activeTab === 'drive') {
      if (driveMode === 'start') {
        setDriveStart(now);
      } else {
        setDriveEnd(now);
      }
    }
  }, [activeTab, driveMode, isSettlingPastAlcohol]);

  useEffect(() => {
    try {
      const savedName = localStorage.getItem('last_staff_name') || '';
      if (savedName) setStaffName(savedName);
      const history = JSON.parse(localStorage.getItem('staff_name_history') || '[]');
      setStaffHistory(history);

      const savedFlights = JSON.parse(localStorage.getItem('custom_flight_options') || '[]');
      if (savedFlights && Array.isArray(savedFlights) && savedFlights.length > 0) {
        const merged = Array.from(new Set([...DEFAULT_FLIGHT_OPTIONS, ...savedFlights]));
        setFlightOptions(merged);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  const verifyTodayStartAlcohol = async (targetStaff: string): Promise<boolean> => {
    const clean = targetStaff.replace(/[\s ]+/g, '').trim();
    if (!clean) return true;

    try {
      const now = new Date();
      const searchStart = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

      const { data, error } = await supabase
        .from('check_alcohol')
        .select('id, staff_name, notes, checked_at')
        .gte('checked_at', searchStart);

      if (error || !data) return true;

      const hasStartAlcohol = data.some(
        (r) => isNameMatch(r.staff_name, clean) && r.notes && r.notes.includes('出勤時')
      );

      if (!hasStartAlcohol) {
        setMissingStartAlcoholAlert(true);
        return false;
      }
      return true;
    } catch (e) {
      console.error('Failed to check start alcohol:', e);
      return true;
    }
  };

  useEffect(() => {
    if (activeTab === 'drive' && driveMode === 'start' && staffName.trim()) {
      verifyTodayStartAlcohol(staffName);
    }
  }, [activeTab, driveMode]);

  const fetchVehicleLastMeter = async (targetVehicle: string) => {
    if (!targetVehicle || targetVehicle === 'その他') {
      setLastRecordedMeter(null);
      return;
    }
    setFetchingLastMeter(true);
    try {
      const { data, error } = await supabase
        .from('check_driving_report')
        .select('id, staff_name, start_at, start_meter, end_meter, created_at')
        .eq('vehicle_name', targetVehicle)
        .order('created_at', { ascending: false })
        .limit(1);

      if (error) throw error;
      if (data && data.length > 0) {
        const prev = data[0];
        const val = prev.end_meter !== null ? Number(prev.end_meter) : Number(prev.start_meter);
        setLastRecordedMeter(val);
        setStartMeter(String(val));

        if (prev.end_meter === null) {
          setVehicleUnfinishedAlert({
            vehicleName: targetVehicle,
            staffName: prev.staff_name || '前回使用者',
            startAt: prev.start_at,
            driveId: prev.id,
          });
        }
      } else {
        setLastRecordedMeter(null);
      }
    } catch (e) {
      console.error('Failed to fetch last meter:', e);
    } finally {
      setFetchingLastMeter(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'drive' && driveMode === 'start') {
      const target = vehicle === 'その他' ? customVehicle : vehicle;
      fetchVehicleLastMeter(target);
    }
  }, [vehicle, customVehicle, activeTab, driveMode]);

  const fetchActiveDrives = async () => {
    try {
      const { data, error } = await supabase
        .from('check_driving_report')
        .select('*')
        .is('end_meter', null)
        .order('start_at', { ascending: false })
        .limit(50);
      if (error) throw error;

      const driveList = data || [];
      setActiveDrives(driveList);

      if (driveList.length > 0) {
        const myActive = driveList.find((d) => isNameMatch(d.staff_name, staffName));
        if (myActive) {
          setSelectedDriveId(myActive.id);
        } else {
          setSelectedDriveId(driveList[0].id);
        }
      } else {
        setSelectedDriveId('');
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    fetchActiveDrives();
  }, [activeTab, staffName]);

  const saveStaffNameHistory = (name: string) => {
    if (!name.trim()) return;
    try {
      localStorage.setItem('last_staff_name', name);
      const updated = Array.from(new Set([name, ...staffHistory])).slice(0, 10);
      localStorage.setItem('staff_name_history', JSON.stringify(updated));
      setStaffHistory(updated);
    } catch (e) {
      console.error(e);
    }
  };

  const myPendingDrives = activeDrives.filter((d) => isNameMatch(d.staff_name, staffName));
  const myLatestPendingDrive = myPendingDrives.length > 0 ? myPendingDrives[0] : null;

  const alcNum = parseFloat(alcoholVal);
  const isAlcoholWarning = !isNaN(alcNum) && alcNum > 0 && alcNum < 0.15;
  const isAlcoholDanger = !isNaN(alcNum) && alcNum >= 0.15 && alcNum < 0.25;
  const isAlcoholFlashing = !isNaN(alcNum) && alcNum >= 0.25;

  const currentStartMeterNum = parseFloat(startMeter);
  const isStartMeterDecreased =
    lastRecordedMeter !== null && !isNaN(currentStartMeterNum) && currentStartMeterNum < lastRecordedMeter;
  const isStartMeterDigitError =
    lastRecordedMeter !== null &&
    lastRecordedMeter > 0 &&
    !isNaN(currentStartMeterNum) &&
    (currentStartMeterNum < lastRecordedMeter * 0.2 || currentStartMeterNum > lastRecordedMeter * 2.5);
  const isStartMeterGapLarge =
    lastRecordedMeter !== null &&
    !isNaN(currentStartMeterNum) &&
    !isStartMeterDecreased &&
    !isStartMeterDigitError &&
    currentStartMeterNum - lastRecordedMeter >= 200;

  // アルコールチェック登録の実行関数
  // 記録処理の多重実行を防ぐ（確認ダイアログのボタン連打などで二重・三重に記録されるのを防止）
  const withActionLock = (fn: () => Promise<void>) => async () => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    try {
      await fn();
    } finally {
      actionLockRef.current = false;
    }
  };

  const executeAlcoholInsert = withActionLock(async () => {
    const checker = checkerType === 'その他' ? customChecker : checkerType;
    const timingLabel = alcoholMode === 'start' ? '出勤時' : '退勤時';
    const isPastRecord = isSettlingPastAlcohol;

    setSubmitting(true);
    setSuccessMsg('');

    try {
      // 位置情報による事業所内判定（半径 GEOFENCE_RADIUS_M 以内）
      setGeoChecking(true);
      const geo = await checkGeofence().finally(() => setGeoChecking(false));
      setGeoDenied(!!geo.permissionDenied);

      if (geo.status === 'outside' && GEOFENCE_MODE === 'block') {
        setCheckerAttendanceAlert(null);
        setDialogError(
          `事業所の外からは記録できません。\n現在地は事業所から約${geo.distanceM}m 離れています（許容範囲 ${GEOFENCE_RADIUS_M}m、測位誤差 ±${geo.accuracyM}m）。\n事業所内にいる場合は、窓際などで少し待ってから再度送信してください。`
        );
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const geoNote =
        geo.status === 'unavailable'
          ? `【位置確認不可: ${geo.reason}】`
          : geo.status === 'outside'
          ? `【位置: 事業所外 約${geo.distanceM}m】`
          : '';

      saveStaffNameHistory(staffName);

      const healthNote = alcoholMode === 'start' ? `【体調: ${basicHealthStatus === '良' ? '異常なし' : '要報告'}】` : '';
      const handNote = alcoholMode === 'start' ? `【手の衛生: ${handHygieneStatus === '良' ? '良好' : '要確認'}】` : '';
      const settlePrefix =
        isPastRecord && alcoholMode === 'finish'
          ? settlingDateLabel
            ? `[${settlingDateLabel}分精算]`
            : '[前回分精算]'
          : '';

      const finalNotes = [timingLabel, settlePrefix, geoNote, healthNote, handNote, alcoholNotes]
        .filter(Boolean)
        .join(' ')
        .trim();

      const targetCheckedAtIso = new Date(alcoholDate).toISOString();

      const baseRow = {
        checked_at: targetCheckedAtIso,
        staff_name: staffName,
        checker_name: checker,
        alcohol_value: parseFloat(alcoholVal),
        notes: finalNotes,
      };

      let { error } = await supabase.from('check_alcohol').insert([
        {
          ...baseRow,
          geo_status: geo.status,
          geo_lat: geo.lat,
          geo_lng: geo.lng,
          geo_accuracy_m: geo.accuracyM,
          geo_distance_m: geo.distanceM,
        },
      ]);

      // データベースに位置情報の列がまだ無い場合（SQL適用前）は、従来どおりの形式で記録する
      if (error && /geo_/.test(`${error.message || ''} ${error.details || ''}`)) {
        const fallbackNote = geo.status === 'inside' ? `【位置: 事業所内 約${geo.distanceM}m】` : '';
        ({ error } = await supabase
          .from('check_alcohol')
          .insert([{ ...baseRow, notes: [finalNotes, fallbackNote].filter(Boolean).join(' ') }]));
      }
      if (error) throw error;

      setAlcoholVal('');
      setAlcoholNotes('');
      setBasicHealthStatus('');
      setHandHygieneStatus('');
      setCheckerAttendanceAlert(null);

      if (alcoholMode === 'start') {
        manualDateRef.current.alcohol = false;
        setAlcoholDate(getNowJST());
        applyAlcoholModeInternal('finish');
        setFullscreenAlert({
          type: 'alcohol_start',
        });
      } else if (isSettlingPastAlcohol) {
        const finishedLabel = settlingDateLabel || '前回';
        resetSettling();
        manualDateRef.current.alcohol = false;
        applyAlcoholModeInternal('start');
        setSuccessMsg(`${finishedLabel}の退勤時の記録を完了しました！続けて本日の「① 出勤時」を記録してください。`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      manualDateRef.current.alcohol = false;
      setAlcoholDate(getNowJST());
      setSuccessMsg('送信が完了しました！');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      // 確認者の確認ダイアログが開いたままだとエラーが裏に隠れて見えないため、必ず閉じる
      setCheckerAttendanceAlert(null);
      const msg: string = err?.message || 'Supabase接続エラー';
      if (msg.includes('二重送信を防止')) {
        // データベース側で同じ記録が既にあると判定された → 「すでに完了」画面で知らせる
        setDuplicateAlcoholAlert({ isStart: alcoholMode === 'start' });
      } else {
        setDialogError(msg);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
      setIsCooldown(true);
      setTimeout(() => {
        setIsCooldown(false);
      }, 3000);
    }
  });

  // 出発記録の実行関数
  const executeStartDrive = withActionLock(async () => {
    saveStaffNameHistory(staffName);
    const v = vehicle === 'その他' ? customVehicle : vehicle;
    const d = destination === 'その他' ? customDestination : destination;
    if (!startMeter) {
      setDialogError('乗車時メーターを入力してください');
      return;
    }

    setSubmitting(true);
    setSuccessMsg('');

    try {
      const { error } = await supabase.from('check_driving_report').insert([
        {
          staff_name: staffName,
          vehicle_name: v,
          destination: d,
          passenger: passenger,
          start_at: new Date(driveStart).toISOString(),
          start_meter: parseFloat(startMeter),
        },
      ]);
      if (error) throw error;

      setStartMeter('');
      setPassenger('');
      setStartMeterGapConfirmAlert(null);
      await fetchActiveDrives();

      setFullscreenAlert({
        type: 'drive_start',
      });
      setSuccessMsg('送信が完了しました！');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      // 確認ダイアログの裏にエラーが隠れないように閉じる
      setStartMeterGapConfirmAlert(null);
      setDialogError(err.message || 'Supabase接続エラー');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
      setIsCooldown(true);
      setTimeout(() => {
        setIsCooldown(false);
      }, 3000);
    }
  });

  // 帰社記録の実行関数（選択された自分の古い運行データに対して、個別の乗車時メーターを基準に安全に更新）
  const executeFinishDrive = withActionLock(async () => {
    if (!selectedDriveId) throw new Error('完了対象の運行データを選択してください');
    if (!endMeter) throw new Error('降車時メーターを入力してください');

    const selectedDrive = activeDrives.find((d) => d.id === selectedDriveId);
    const startM = selectedDrive ? Number(selectedDrive.start_meter) : 0;
    const endM = parseFloat(endMeter);

    if (endM < startM) {
      throw new Error(
        `選択した運行の乗車時メーター（${startM} km）に対し、降車時メーター（${endM} km）が小さくなっています。数値を再確認してください。`
      );
    }

    setSubmitting(true);
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('check_driving_report')
        .update({
          end_at: new Date(driveEnd).toISOString(),
          end_meter: endM,
          refuel_liters: refuelLiters ? parseFloat(refuelLiters) : null,
          notes: driveNotes,
        })
        .eq('id', selectedDriveId);

      if (error) throw error;

      setEndMeter('');
      setRefuelLiters('');
      setDriveNotes('');
      await fetchActiveDrives();
      setDriveMode('start');
      setDistanceConfirmAlert(null);
      setSuccessMsg('送信が完了しました！');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      // 確認ダイアログの裏にエラーが隠れないように閉じる
      setDistanceConfirmAlert(null);
      setDialogError(err.message || 'Supabase接続エラー');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
      setIsCooldown(true);
      setTimeout(() => {
        setIsCooldown(false);
      }, 3000);
    }
  });

  // フォームの自動送信（入力欄で Enter・スマホの「実行」キーなど）は無効にする。
  // 送信は最下段の記録ボタンを押したときだけ（handleSubmit をボタンの onClick から呼ぶ）
  const blockImplicitSubmit = (e: React.FormEvent) => {
    e.preventDefault();
  };

  // 入力欄で Enter / 「次へ」を押したら、送信せずに次の入力欄へ移動する
  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const native = e.nativeEvent as KeyboardEvent;
    // 日本語入力の変換確定の Enter はそのまま通す
    if (native.isComposing || native.keyCode === 229) return;
    const target = e.target as HTMLElement;
    if (target.tagName !== 'INPUT') return; // 複数行の欄（改行）やボタンは対象外
    e.preventDefault();

    // 時刻の変更画面などのダイアログ内では移動しない
    if (target.closest('[data-dialog]')) return;

    const fields = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea')
    ).filter((el) => {
      const input = el as HTMLInputElement;
      return !input.disabled && input.type !== 'hidden' && el.offsetParent !== null && !el.closest('[data-dialog]');
    });
    const next = fields[fields.indexOf(target) + 1];
    if (next) next.focus();
    else target.blur(); // 最後の欄ならキーボードを閉じるだけ
  };

  // 送信ボタンの連打・通信待ち中の再送信を防ぐ（確認中の通信が終わるまで次の送信を受け付けない）
  const handleSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (submitLockRef.current || submitting || isCooldown) return;
    submitLockRef.current = true;
    setPrechecking(true);
    try {
      await handleSubmitInner();
    } finally {
      submitLockRef.current = false;
      setPrechecking(false);
    }
  };

  const handleSubmitInner = async () => {

    if (!staffName.trim()) {
      setDialogError('あなたのお名前を入力してください');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const cleanStaff = staffName.replace(/[\s ]+/g, '').trim();
    const { startIso } = getBusinessRangeJST();

    if (
      (activeTab === 'alcohol' && alcoholMode === 'start') ||
      (activeTab === 'drive' && driveMode === 'start')
    ) {
      const { data: pastDrives, error: pastDriveError } = await supabase
        .from('check_driving_report')
        .select('id, vehicle_name, start_meter, start_at, staff_name')
        .is('end_meter', null)
        .lt('start_at', startIso)
        .order('start_at', { ascending: false });

      if (!pastDriveError && pastDrives) {
        const myUnfinishedDrive = pastDrives.find((d) => isNameMatch(d.staff_name, cleanStaff));
        if (myUnfinishedDrive) {
          const driveSlot = getBusinessSlotForDate(myUnfinishedDrive.start_at);
          setUnsettledAlert({
            type: 'drive',
            message: `${driveSlot.dateLabel}の【${myUnfinishedDrive.vehicle_name}】の帰社記録が完了していません！`,
            targetVehicle: myUnfinishedDrive.vehicle_name,
            targetDriveId: myUnfinishedDrive.id,
            unsettledDateLabel: driveSlot.dateLabel,
          });
          return;
        }
      }

      // 出勤と退勤のペアで判定（稼働枠や日付をまたぐ勤務・残業でも誤判定しない）
      const attendance = await fetchMyAttendanceState(cleanStaff);
      if (attendance) {
        const decision = decideStart(attendance);
        if (decision.kind === 'unsettled') {
          showUnsettledAlcohol(decision.start);
          return;
        }
        if (decision.kind === 'duplicate' && activeTab === 'alcohol') {
          setDuplicateAlcoholAlert({ isStart: true });
          return;
        }
      }
    }

    if (activeTab === 'drive' && driveMode === 'start') {
      const ok = await verifyTodayStartAlcohol(staffName);
      if (!ok) return;

      if (!startMeter) {
        setDialogError('乗車時メーターを入力してください');
        return;
      }

      if (isStartMeterDecreased) {
        setDialogError(
          `乗車時メーター（${currentStartMeterNum} km）が前回の最終記録（${lastRecordedMeter} km）より小さくなっています。数値を再確認してください。`
        );
        return;
      }

      if (isStartMeterDigitError) {
        setDialogError(
          `乗車時メーター（${currentStartMeterNum} km）の桁数が前回の記録（${lastRecordedMeter} km）と大きく異なります。桁間違いがないか確認してください。`
        );
        return;
      }

      if (lastRecordedMeter !== null && currentStartMeterNum - lastRecordedMeter >= 200) {
        setStartMeterGapConfirmAlert({
          gapDistance: (currentStartMeterNum - lastRecordedMeter).toFixed(1),
          lastMeter: lastRecordedMeter,
          currentMeter: currentStartMeterNum,
        });
        return;
      }

      await executeStartDrive();
      return;
    }

    if (activeTab === 'fish') {
      const badItems: string[] = [];
      if (healthStatus === '否') badItems.push('健康状態（否）');
      if (handWashing === '未実施') badItems.push('手洗い（未実施）');
      if (productCheck === 'わるい') badItems.push('商品確認（わるい）');
      if (fishWashing === 'わるい') badItems.push('魚体洗浄（わるい）');
      if (workTemp === 'わるい') badItems.push('作業温度（わるい）');
      if (facilityHygiene === 'わるい') badItems.push('施設の衛生（わるい）');
      if (toolsHygiene === 'わるい') badItems.push('用具・備品の衛生（わるい）');

      if (badItems.length > 0 && !fishNotes.trim()) {
        setNotesRequiredAlert({
          sectionName: '生魚加工衛生管理',
          badItemsText: badItems.join('、'),
        });
        return;
      }
    }

    if (activeTab === 'kowari') {
      const badItems: string[] = [];
      if (kowariHealthStatus === '否') badItems.push('健康状態（否）');
      if (kowariHandHygiene === '未実施') badItems.push('手の衛生実施（未実施）');
      if (kowariWorkTemp === 'わるい') badItems.push('作業温度（わるい）');
      if (kowariFacilityHygiene === 'わるい') badItems.push('施設の衛生（わるい）');
      if (kowariToolsHygiene === 'わるい') badItems.push('用具・備品の衛生（わるい）');
      if (kowariLabelCheck === 'わるい') badItems.push('食品表示ラベル貼付（わるい）');

      if (badItems.length > 0 && !kowariNotes.trim()) {
        setNotesRequiredAlert({
          sectionName: '小割加工衛生管理',
          badItemsText: badItems.join('、'),
        });
        return;
      }
    }

    if (activeTab === 'temp') {
      const badItems: string[] = [];
      if (storageHygieneStatus === 'わるい') badItems.push('保管庫 衛生・整頓状況（わるい）');
      if (processingZoneStatus === 'わるい') badItems.push('太物売場 衛生・整頓状況（わるい）');
      if (floorHygieneStatus === 'わるい') badItems.push('売場 衛生・整頓状況（わるい）');
      if (pestEvidence === '問題発生') badItems.push('害獣の痕跡（問題発生）');

      if (badItems.length > 0 && !tempNotes.trim()) {
        setNotesRequiredAlert({
          sectionName: '保管庫・売場 衛生管理',
          badItemsText: badItems.join('、'),
        });
        return;
      }
    }

    if (activeTab === 'drive' && driveMode === 'finish') {
      if (!selectedDriveId) {
        setDialogError('完了対象の運行データを選択してください');
        return;
      }
      if (!endMeter) {
        setDialogError('降車時メーターを入力してください');
        return;
      }
      const selectedDrive = activeDrives.find((d) => d.id === selectedDriveId);
      const startM = selectedDrive ? Number(selectedDrive.start_meter) : 0;
      const endM = parseFloat(endMeter);

      if (endM < startM) {
        setDialogError(`選択した運行の乗車時メーター（${startM} km）に対し、降車時メーター（${endM} km）が小さくなっています。数値を再確認してください。`);
        return;
      }

      const diff = endM - startM;
      if (diff > 200) {
        setDistanceConfirmAlert({
          calculatedDistance: diff.toFixed(1),
        });
        return;
      }

      await executeFinishDrive();
      return;
    }

    if (activeTab === 'alcohol') {
      if (alcoholMode === 'finish' && myLatestPendingDrive) {
        setDrivePendingAlert({
          vehicleName: myLatestPendingDrive.vehicle_name,
          driveId: myLatestPendingDrive.id,
        });
        return;
      }

      if (alcoholMode === 'start') {
        if (!basicHealthStatus) {
          setDialogError('体調チェックを選択してください');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (!handHygieneStatus) {
          setDialogError('手の衛生チェックを選択してください');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
      }

      const checker = checkerType === 'その他' ? customChecker : checkerType;
      if (!checker.trim()) {
        setDialogError('確認者を入力してください');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const cleanChecker = checker.replace(/[\s ]+/g, '').trim();
      if (
        cleanStaff === cleanChecker ||
        cleanStaff.startsWith(cleanChecker) ||
        cleanChecker.startsWith(cleanStaff) ||
        cleanStaff.includes(cleanChecker)
      ) {
        setDialogError('「あなたのお名前」と「確認者」に同一人物（ご自身）は指定できません。必ず別の確認者を選んでください。');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      if (alcoholVal === '') {
        setDialogError('アルコール測定値を入力してください');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const isPastRecord = isSettlingPastAlcohol;

      if (isPastRecord) {
        // 後日入力（退勤忘れの精算）
        if (settlingStartIso) {
          const attendance = await fetchMyAttendanceState(cleanStaff);
          if (attendance) {
            const settle = decideSettle(
              attendance,
              { id: settlingStartId || undefined, checkedAtIso: settlingStartIso },
              new Date(alcoholDate)
            );
            if (settle.kind === 'already_settled') {
              resetSettling();
              applyAlcoholModeInternal('start');
              setDialogError('この出勤に対する退勤はすでに記録されています（二重入力を防止しました）。続けて「① 出勤時」を記録してください。');
              window.scrollTo({ top: 0, behavior: 'smooth' });
              return;
            }
            if (settle.kind === 'before_start') {
              setDialogError(`退勤時刻が出勤時刻（${formatDisplayJST(settlingStartIso)}）より前になっています。実際に退勤した時刻に直してください。`);
              window.scrollTo({ top: 0, behavior: 'smooth' });
              return;
            }
            if (settle.kind === 'in_future') {
              setDialogError('退勤時刻が現在より後になっています。実際に退勤した時刻に直してください。');
              window.scrollTo({ top: 0, behavior: 'smooth' });
              return;
            }
          }
        }
      }

      if (!isPastRecord && alcoholMode === 'finish') {
        // 出勤とのペアで判定（出勤時の重複は上の出勤チェックで判定済み）
        const attendance = await fetchMyAttendanceState(cleanStaff);
        if (attendance) {
          const decision = decideFinish(attendance);
          if (decision.kind === 'missing_start') {
            applyAlcoholModeInternal('start');
            setMissingStartForFinishAlert(true);
            return;
          }
          if (decision.kind === 'duplicate') {
            setDuplicateAlcoholAlert({ isStart: false });
            return;
          }
          if (decision.kind === 'unsettled') {
            showUnsettledAlcohol(decision.start);
            return;
          }
        }
      }

      if (!isPastRecord) {
        const now = new Date();
        const searchStart = new Date(now.getTime() - 36 * 60 * 60 * 1000).toISOString();

        const { data: existingRecords, error: checkError } = await supabase
          .from('check_alcohol')
          .select('id, checked_at, notes, staff_name')
          .gte('checked_at', searchStart)
          .order('checked_at', { ascending: false });

        if (!checkError && existingRecords) {
          const checkerLogs = existingRecords.filter((r) => isNameMatch(r.staff_name, cleanChecker));

          if (checkerLogs.length > 0) {
            const latestCheckerLog = checkerLogs[0];
            const isLatestFinished = latestCheckerLog.notes && latestCheckerLog.notes.includes('退勤時');

            if (isLatestFinished) {
              setCheckerAttendanceAlert({
                checkerName: checker,
                statusType: 'already_finished',
              });
              return;
            }
          } else {
            if (alcoholMode === 'finish') {
              setCheckerAttendanceAlert({
                checkerName: checker,
                statusType: 'not_started',
              });
              return;
            }
          }
        }
      }

      await executeAlcoholInsert();
      return;
    }

    setSubmitting(true);
    setSuccessMsg('');

    try {
      if (activeTab === 'receiving') {
        saveStaffNameHistory(staffName);
        let flightNameToSave = selectedFlight;
        if (selectedFlight === 'その他') {
          if (!customFlight.trim()) throw new Error('便名を入力してください');
          flightNameToSave = customFlight.trim();

          if (!flightOptions.includes(flightNameToSave)) {
            const updated = [...flightOptions, flightNameToSave];
            setFlightOptions(updated);
            try {
              localStorage.setItem('custom_flight_options', JSON.stringify(updated.filter((f) => !DEFAULT_FLIGHT_OPTIONS.includes(f))));
            } catch (err) {
              console.error(err);
            }
          }
        }

        if (!pkgStatus) throw new Error('外観・包装の破損有無を選択してください');
        if (!freshnessStatus) throw new Error('鮮度・においを選択してください');
        if (!transitTempStatus) throw new Error('輸送温度を選択してください');

        const hasBad = pkgStatus === 'わるい' || freshnessStatus === 'わるい' || transitTempStatus === 'わるい';
        if (hasBad && !receivingNotes.trim()) {
          throw new Error('「わるい」が選択されている項目があります。特記事項に具体的な状態や対応内容を必ず記入してください。');
        }

        const { error } = await supabase.from('check_receiving').insert([
          {
            checked_at: new Date(receivingDate).toISOString(),
            staff_name: staffName,
            flight_name: flightNameToSave,
            pkg_status: pkgStatus,
            freshness_status: freshnessStatus,
            transit_temp_status: transitTempStatus,
            notes: receivingNotes.trim() || null,
          },
        ]);
        if (error) throw error;

        setSelectedFlight(flightNameToSave);
        setCustomFlight('');
        setPkgStatus('');
        setFreshnessStatus('');
        setTransitTempStatus('');
        setReceivingNotes('');
      } else if (activeTab === 'fish') {
        saveStaffNameHistory(staffName);
        if (!healthStatus) throw new Error('健康状態を選択してください');
        if (!handWashing) throw new Error('手洗い実施を選択してください');
        if (!productCheck) throw new Error('商品確認を選択してください');
        if (!fishWashing) throw new Error('魚体洗浄を選択してください');
        if (!workTemp) throw new Error('作業温度を選択してください');
        if (!facilityHygiene) throw new Error('施設の衛生を選択してください');
        if (!toolsHygiene) throw new Error('用具・備品の衛生を選択してください');

        const { error } = await supabase.from('check_fish_processing').insert([
          {
            checked_at: new Date(fishDate).toISOString(),
            staff_name: staffName,
            health_status: healthStatus,
            hand_washing: handWashing === '実施済み',
            product_check: productCheck,
            fish_washing: fishWashing,
            work_temp: workTemp,
            facility_hygiene: facilityHygiene,
            tools_hygiene: toolsHygiene,
            notes: fishNotes,
          },
        ]);
        if (error) throw error;
        setHealthStatus('');
        setHandWashing('');
        setProductCheck('');
        setFishWashing('');
        setWorkTemp('');
        setFacilityHygiene('');
        setToolsHygiene('');
        setFishNotes('');
      } else if (activeTab === 'kowari') {
        saveStaffNameHistory(staffName);
        const itemNameToSave = kowariItemType === 'その他' ? customKowariItem.trim() : kowariItemType;
        if (!itemNameToSave) throw new Error('「何をしますか？」の項目を入力してください');

        if (!kowariHealthStatus) throw new Error('健康状態を選択してください');
        if (!kowariHandHygiene) throw new Error('手の衛生実施を選択してください');
        if (!kowariWorkTemp) throw new Error('作業温度を選択してください');
        if (!kowariFacilityHygiene) throw new Error('施設の衛生を選択してください');
        if (!kowariToolsHygiene) throw new Error('用具・備品の衛生を選択してください');
        if (!kowariLabelCheck) throw new Error('食品表示ラベル貼付を選択してください');

        const { error } = await supabase.from('check_kowari_processing').insert([
          {
            checked_at: new Date(kowariDate).toISOString(),
            staff_name: staffName,
            item_type: itemNameToSave,
            health_status: kowariHealthStatus,
            hand_hygiene: kowariHandHygiene,
            work_temp: kowariWorkTemp,
            facility_hygiene: kowariFacilityHygiene,
            tools_hygiene: kowariToolsHygiene,
            label_check: kowariLabelCheck,
            notes: kowariNotes,
          },
        ]);
        if (error) throw error;
        setKowariItemType(KOWARI_ITEM_OPTIONS[0]);
        setCustomKowariItem('');
        setKowariHealthStatus('');
        setKowariHandHygiene('');
        setKowariWorkTemp('');
        setKowariFacilityHygiene('');
        setKowariToolsHygiene('');
        setKowariLabelCheck('');
        setKowariNotes('');
      } else if (activeTab === 'temp') {
        saveStaffNameHistory(staffName);
        if (mainFreezerTemp === '') throw new Error('「本庫温度」を入力してください');
        if (!isTempValid(mainFreezerTemp, -40, 0)) throw new Error('本庫温度の数値が異常です（許容範囲: -40℃ 〜 0℃）');

        if (room2Temp === '') throw new Error('「2号室温度」を入力してください');
        if (!isTempValid(room2Temp, -40, 0)) throw new Error('2号室温度の数値が異常です（許容範囲: -40℃ 〜 0℃）');

        if (fishStorageTemp === '') throw new Error('「鮮魚庫温度」を入力してください');
        if (!isTempValid(fishStorageTemp, -15, 15)) throw new Error('鮮魚庫温度の数値が異常です（許容範囲: -15℃ 〜 15℃）');

        if (constantFloorTemp === '') throw new Error('「定温売場温度」を入力してください');
        if (!isTempValid(constantFloorTemp, -5, 45)) throw new Error('定温売場温度の数値が異常です（許容範囲: -5℃ 〜 45℃）');

        if (floorTemp === '') throw new Error('「売場温度（場内実測）」を入力してください');
        if (!isTempValid(floorTemp, -5, 45)) throw new Error('売場温度の数値が異常です（許容範囲: -5℃ 〜 45℃）');

        if (!storageHygieneStatus) throw new Error('「保管庫 衛生・整頓状況」を選択してください');
        if (!processingZoneStatus) throw new Error('「太物売場 衛生・整頓状況」を選択してください');
        if (!floorHygieneStatus) throw new Error('「売場 衛生・整頓状況」を選択してください');
        if (!pestEvidence) throw new Error('「害獣の痕跡」を選択してください');

        const { error } = await supabase.from('check_temp_hygiene').insert([
          {
            checked_at: new Date(tempDate).toISOString(),
            staff_name: staffName,
            main_freezer_temp: parseInt(mainFreezerTemp, 10),
            room2_freezer_temp: parseInt(room2Temp, 10),
            fish_storage_temp: parseInt(fishStorageTemp, 10),
            constant_floor_temp: parseInt(constantFloorTemp, 10),
            floor_temp: parseInt(floorTemp, 10),
            storage_hygiene_status: storageHygieneStatus,
            processing_zone_status: processingZoneStatus,
            floor_hygiene_status: floorHygieneStatus,
            pest_evidence: pestEvidence,
            notes: tempNotes,
          },
        ]);
        if (error) throw error;
        setMainFreezerTemp('');
        setRoom2Temp('');
        setFishStorageTemp('');
        setConstantFloorTemp('');
        setFloorTemp('');
        setStorageHygieneStatus('');
        setProcessingZoneStatus('');
        setFloorHygieneStatus('');
        setPestEvidence('');
        setTempNotes('');
      } else if (activeTab === 'closing') {
        saveStaffNameHistory(staffName);
        if (closingMainTemp === '') throw new Error('「本庫温度」を入力してください');
        if (!isTempValid(closingMainTemp, -40, 0)) throw new Error('本庫温度の数値が異常です（許容範囲: -40℃ 〜 0℃）');

        if (closingRoom2Temp === '') throw new Error('「2号室温度」を入力してください');
        if (!isTempValid(closingRoom2Temp, -40, 0)) throw new Error('2号室温度の数値が異常です（許容範囲: -40℃ 〜 0℃）');

        const { error } = await supabase.from('check_temp_closing').insert([
          {
            checked_at: new Date(closingDate).toISOString(),
            staff_name: staffName,
            main_freezer_temp: parseInt(closingMainTemp, 10),
            room2_freezer_temp: parseInt(closingRoom2Temp, 10),
            notes: closingNotes,
          },
        ]);
        if (error) throw error;
        setClosingMainTemp('');
        setClosingRoom2Temp('');
        setClosingNotes('');
      }

      // 送信後は記録日時を自動（現在時刻）に戻す
      manualDateRef.current = {};
      setSuccessMsg('送信が完了しました！');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setDialogError(err.message || 'Supabase接続エラー');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
      setIsCooldown(true);
      setTimeout(() => {
        setIsCooldown(false);
      }, 3000);
    }
  };

  const currentCheckerOptions = alcoholMode === 'finish' ? CHECKER_OPTIONS_FINISH : CHECKER_OPTIONS_START;

  return (
    <main
      className="min-h-screen bg-slate-950 text-white pb-32 font-sans overflow-x-hidden antialiased"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* 見出しとタブは一緒に画面上部に固定（文字サイズを変えても重ならない） */}
      <div className="sticky top-0 z-30 shadow-2xl">
      <header className="bg-black text-white px-4 py-3 border-b-2 border-slate-800 flex items-center justify-between gap-2">
        <h1 className="min-w-0 text-[min(1.125rem,17px)] sm:text-2xl font-black text-white leading-tight whitespace-nowrap overflow-hidden text-ellipsis">
          業務管理チェックシート
        </h1>
        <button
          type="button"
          onClick={() => setFontPanelOpen((v) => !v)}
          aria-expanded={fontPanelOpen}
          className={`shrink-0 min-h-[44px] px-2.5 py-1 rounded-xl border-2 font-black flex flex-col items-center justify-center leading-none ${
            fontPanelOpen ? 'bg-amber-400 text-black border-amber-200' : 'bg-slate-800 text-white border-slate-500'
          }`}
        >
          <span className="text-[18px] leading-none">あ</span>
          <span className="text-[10px] mt-0.5 whitespace-nowrap">文字サイズ</span>
        </button>
      </header>

      {fontPanelOpen && (
        <div className="bg-slate-950 border-b-2 border-amber-400 px-3 py-3 space-y-2">
          <p className="text-sm font-black text-amber-300 text-center">見やすい文字の大きさを選んでください</p>
          <div className="grid grid-cols-4 gap-2 max-w-xl mx-auto">
            {FONT_SCALES.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => chooseFontScale(f.key)}
                aria-pressed={fontScale === f.key}
                className={`min-h-[4rem] rounded-xl border-2 font-black flex flex-col items-center justify-center gap-0.5 ${
                  fontScale === f.key ? 'bg-blue-600 text-white border-blue-300' : 'bg-slate-800 text-white border-slate-600'
                }`}
              >
                {/* 選んだ時の大きさの見本 */}
                <span className="leading-none" style={{ fontSize: `${20 * f.scale}px` }}>あ</span>
                <span className="text-xs">{f.label}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setFontPanelOpen(false)}
            className="w-full max-w-xl mx-auto block min-h-[2.75rem] rounded-xl bg-slate-800 text-slate-200 border border-slate-600 font-black text-sm"
          >
            閉じる
          </button>
        </div>
      )}

      {/* タブナビゲーション */}
      <div className="bg-slate-900 border-b-2 border-slate-800 overflow-x-auto shadow-md">
        <div className="flex px-2 py-2.5 gap-2 min-w-max">
          {TAB_ITEMS.map((tab) => (
            <button
              key={tab.key}
              id={`tab-btn-${tab.key}`}
              type="button"
              onClick={() => selectTab(tab.key)}
              className={`min-h-[3rem] px-4 py-2 text-sm sm:text-base font-black rounded-xl transition-all flex items-center justify-center border-2 ${
                activeTab === tab.key
                  ? 'bg-blue-600 text-white border-blue-400 shadow-lg scale-[1.02]'
                  : 'bg-slate-900 text-white hover:bg-slate-800 border-slate-700'
              }`}
            >
              {tab.icon} {tab.name}
            </button>
          ))}
        </div>
      </div>
      </div>

      <div className="max-w-xl mx-auto p-3.5 space-y-6 select-none">
        {successMsg && (
          <div className="p-4 bg-emerald-950 border-3 border-emerald-400 text-emerald-200 rounded-2xl text-lg sm:text-xl text-center font-black shadow-2xl animate-bounce leading-snug">
            ✅ {successMsg}
          </div>
        )}

        {dialogError && (
          <div className="p-4 bg-red-950 border-3 border-red-500 text-red-100 rounded-2xl shadow-2xl flex flex-col items-center gap-2">
            <div className="flex items-center gap-2 text-lg font-black text-red-400">
              <span>⚠️</span>
              <span>入力内容をご確認ください</span>
            </div>
            <p className="text-base font-bold text-center leading-snug whitespace-pre-line">{dialogError}</p>
            <button
              type="button"
              onClick={() => setDialogError('')}
              className="mt-1 px-8 min-h-[2.75rem] py-1.5 bg-red-600 hover:bg-red-500 text-white font-black rounded-xl text-sm shadow flex items-center justify-center border-2 border-red-400"
            >
              閉じる
            </button>
          </div>
        )}

        <form onSubmit={blockImplicitSubmit} onKeyDown={handleFormKeyDown} className="space-y-6">
          {/* ① あなたのお名前入力カード */}
          <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700">
            <label className="block text-xl font-black text-white mb-2 leading-tight">
              あなたのお名前 <span className="text-red-400 text-2xl">*</span>
            </label>
            <input
              type="text"
              list="staffList"
              required
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              placeholder="お名前を入力（例：山田 太郎）"
              className="w-full text-xl font-black min-h-[3.625rem] py-2 px-4 border-2 border-slate-300 bg-white text-slate-950 rounded-xl focus:border-blue-600 outline-none placeholder-slate-400 shadow-inner"
            />
            <datalist id="staffList">
              {staffHistory.map((name, i) => (
                <option key={i} value={name} />
              ))}
            </datalist>
          </div>

          {/* タブごとの記入部分（フリックでこの部分だけが横に動き、隣のタブが続いて見える） */}
          <div ref={sliderRef} className="relative" onTouchCancel={handleTouchEnd}>
            {dragOffset !== 0 && (() => {
              const idx = TAB_ORDER.indexOf(activeTab);
              const neighbor = dragOffset < 0 ? TAB_ITEMS[idx + 1] : TAB_ITEMS[idx - 1];
              if (!neighbor) return null;
              return (
                <div
                  aria-hidden
                  className="absolute top-0 w-full pointer-events-none"
                  style={{
                    // 今の画面のすぐ隣（右または左）に並べ、指の動きに合わせて一緒に動かす
                    left: dragOffset < 0 ? `calc(100% + ${SLIDE_GAP_PX}px)` : `calc(-100% - ${SLIDE_GAP_PX}px)`,
                    transform: `translateX(${dragOffset}px)`,
                    transition: slideAnimating ? `transform ${SLIDE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)` : 'none',
                  }}
                >
                  {/* 見え始める側（右から来るときは左端、左から来るときは右端）に名前を寄せて、すぐ読めるようにする */}
                  <div
                    className={`bg-slate-900 rounded-3xl border-2 border-slate-700 shadow-xl min-h-[60vh] flex flex-col pt-10 px-5 gap-2 ${
                      dragOffset < 0 ? 'items-start text-left' : 'items-end text-right'
                    }`}
                  >
                    <span className="text-5xl">{neighbor.icon}</span>
                    <span className="text-2xl font-black text-white leading-tight">{neighbor.name}</span>
                    <span className="text-sm font-bold text-slate-400">{dragOffset < 0 ? '次の画面 →' : '← 前の画面'}</span>
                  </div>
                </div>
              );
            })()}
            <div
              className="space-y-6"
              style={{
                // 止まっている時は transform を外す（中の時刻変更画面などの表示位置がずれないように）
                transform: dragOffset !== 0 ? `translateX(${dragOffset}px)` : undefined,
                opacity: slideOpacity,
                transition: slideAnimating
                  ? `transform ${SLIDE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${SLIDE_MS}ms ease-out`
                  : 'none',
                willChange: isDragging || slideAnimating ? 'transform' : undefined,
              }}
            >
          {/* 1. 基本チェック */}
          {activeTab === 'alcohol' && (
            <div className="space-y-6">
              <GeoPermissionNotice forceDenied={geoDenied} />
              {isSettlingPastAlcohol && (
                <div className="p-4 bg-amber-950 border-3 border-amber-400 text-amber-200 rounded-2xl shadow-xl space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base sm:text-lg font-black text-amber-300">
                      💡 {settlingDateLabel || '前回'}分の【退勤時の記録】を忘れていますね？
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        resetSettling();
                        applyAlcoholModeInternal('start');
                      }}
                      className="text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded-lg border border-slate-600 font-bold shrink-0"
                    >
                      精算をやめる
                    </button>
                  </div>
                  <p className="text-sm sm:text-base font-black text-slate-100 leading-snug">
                    <span className="text-amber-300">実際に退勤した日時と時刻</span>を記録した後に、
                    <br />
                    本日の記録を行ってください
                  </p>
                </div>
              )}

              <div className="space-y-2">
                <BigDateDisplay value={alcoholDate} onChange={manualDate('alcohol', setAlcoholDate)} />
              </div>

              <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
                <h3 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                  アルコールチェック
                </h3>

                <div className="grid grid-cols-2 gap-2 bg-slate-950 p-1.5 rounded-2xl border-2 border-slate-800">
                  <button
                    type="button"
                    onClick={() => handleSwitchAlcoholMode('start')}
                    className={`min-h-[3.625rem] py-2 px-2 text-xl sm:text-2xl font-black rounded-xl transition-all flex items-center justify-center text-center leading-tight tracking-wider ${
                      alcoholMode === 'start'
                        ? 'bg-blue-600 text-white shadow-md border-2 border-blue-300'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    ① 出勤時
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchAlcoholMode('finish')}
                    className={`min-h-[3.625rem] py-2 px-2 text-xl sm:text-2xl font-black rounded-xl transition-all flex items-center justify-center text-center leading-tight tracking-wider ${
                      alcoholMode === 'finish'
                        ? 'bg-blue-600 text-white shadow-md border-2 border-blue-300'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    ② 退勤時
                  </button>
                </div>

                <div>
                  <div className="flex flex-wrap justify-between items-baseline mb-1.5 gap-1.5">
                    <label className="text-lg font-black text-white leading-snug">
                      確認者（対面確認） <span className="text-red-400">*</span>
                    </label>
                    <span className="text-xs font-black text-amber-300 bg-amber-950 px-2 py-0.5 rounded border border-amber-500">
                      第三者と対面
                    </span>
                  </div>
                  <div className="space-y-2">
                    <select
                      value={checkerType}
                      onChange={(e) => setCheckerType(e.target.value)}
                      className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 rounded-xl text-[max(16px,1.125rem)] font-black bg-white text-slate-950 outline-none focus:border-blue-600 shadow-inner"
                    >
                      {currentCheckerOptions.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                      <option value="その他">その他（手入力）</option>
                    </select>
                    {checkerType === 'その他' && (
                      <input
                        type="text"
                        placeholder="確認者の名前を入力"
                        value={customChecker}
                        onChange={(e) => setCustomChecker(e.target.value)}
                        className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 bg-white rounded-xl text-[max(16px,1.125rem)] font-black text-slate-950 shadow-inner"
                        required
                      />
                    )}
                  </div>
                </div>

                <div className="bg-slate-950 p-4 rounded-2xl border-2 border-slate-800 space-y-3">
                  <div className="flex justify-between items-baseline gap-1">
                    <label className="text-lg font-black text-white leading-snug">
                      アルコール測定値 (mg/L) <span className="text-red-400">*</span>
                    </label>
                    <span className="text-xs font-bold text-slate-400">検知器の数字</span>
                  </div>
                  <div className="flex gap-2.5 items-stretch">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      inputMode="decimal"
                      required
                      value={alcoholVal}
                      onChange={(e) => setAlcoholVal(e.target.value)}
                      className="w-full text-4xl sm:text-5xl font-black min-h-[4.25rem] py-1 px-3 border-2 border-slate-300 rounded-xl text-center bg-white text-slate-950 shadow-inner font-mono focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setAlcoholVal('0.00')}
                      className="min-h-[4.25rem] px-4 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-black rounded-xl shadow-lg whitespace-nowrap flex flex-col items-center justify-center border-2 border-emerald-300 shrink-0"
                    >
                      <span className="text-xs">一発入力</span>
                      <span className="text-2xl mt-0.5 font-mono">0.00</span>
                    </button>
                  </div>

                  {alcoholVal !== '' && (
                    <div className="mt-3 text-center">
                      {alcNum === 0 && (
                        <div className="p-3.5 bg-emerald-950 text-emerald-200 rounded-xl border-2 border-emerald-400 text-lg font-black">
                          ✅ 0.00（正常・運転可）
                        </div>
                      )}
                      {isAlcoholWarning && (
                        <div className="p-3.5 bg-amber-950 text-amber-200 rounded-xl border-2 border-amber-400 text-base font-black leading-snug">
                          ⚠️ 0.15未満（{alcNum} mg/L）再計測または確認を行ってください
                        </div>
                      )}
                      {isAlcoholDanger && (
                        <div className="p-4 bg-red-600 text-white rounded-xl shadow-xl text-base font-black leading-snug border-2 border-white">
                          🚨 0.15以上〜0.25未満：運転禁止！<br />
                          上席に指示を仰ぎ、特記事項に理由を記入してください
                        </div>
                      )}
                      {isAlcoholFlashing && (
                        <div className="p-4 bg-red-700 text-white rounded-xl shadow-2xl animate-pulse border-4 border-yellow-300 text-lg font-black leading-snug">
                          ⚡ 0.25以上：運転厳禁！<br />
                          直ちに上席に連絡してください
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-300 mb-1.5">特記事項・連絡事項</label>
                  <textarea
                    rows={2}
                    value={alcoholNotes}
                    onChange={(e) => setAlcoholNotes(e.target.value)}
                    placeholder="0.15以上の場合や連絡事項があれば記入"
                    className="w-full p-3.5 text-[max(16px,1.125rem)] border-2 border-slate-300 bg-white text-slate-950 rounded-xl focus:border-blue-600 shadow-inner"
                  />
                </div>
              </div>

              {alcoholMode === 'start' && (
                <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
                  <h3 className="font-black text-2xl text-white border-l-8 border-emerald-600 pl-3">
                    体調・衛生チェック
                  </h3>

                  <div className="bg-slate-950 border-2 border-slate-800 p-4 rounded-2xl space-y-3">
                    <div className="flex justify-between items-baseline gap-1">
                      <label className="text-lg sm:text-xl font-black text-white leading-snug">
                        体調チェック <span className="text-red-400">*</span>
                      </label>
                      <span className="text-xs font-bold text-slate-300 bg-slate-800 px-2 py-0.5 rounded border border-slate-600">
                        点検項目
                      </span>
                    </div>

                    <div className="text-sm sm:text-base font-black text-amber-200 bg-amber-950/60 p-3.5 rounded-xl border-2 border-amber-500 leading-snug">
                      ※本人、同居者に発熱、下痢、嘔吐がない
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setBasicHealthStatus('良')}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          basicHealthStatus === '良'
                            ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        ○ よい（症状なし）
                      </button>
                      <button
                        type="button"
                        onClick={() => setBasicHealthStatus('否')}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          basicHealthStatus === '否'
                            ? 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        ○ 否（要報告）
                      </button>
                    </div>
                  </div>

                  <div className="bg-slate-950 border-2 border-slate-800 p-4 rounded-2xl space-y-3">
                    <div className="flex justify-between items-baseline gap-1">
                      <label className="text-lg sm:text-xl font-black text-white leading-snug">
                        手の衛生チェック <span className="text-red-400">*</span>
                      </label>
                      <span className="text-xs font-bold text-slate-300 bg-slate-800 px-2 py-0.5 rounded border border-slate-600">
                        点検項目
                      </span>
                    </div>

                    <div className="text-sm sm:text-base font-black text-amber-200 bg-amber-950/60 p-3.5 rounded-xl border-2 border-amber-500 leading-snug">
                      ※爪の長さ・手荒れ・傷・手指消毒の点検
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setHandHygieneStatus('良')}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          handHygieneStatus === '良'
                            ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        ○ よい（異常なし）
                      </button>
                      <button
                        type="button"
                        onClick={() => setHandHygieneStatus('否')}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          handHygieneStatus === '否'
                            ? 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        ○ 否（要報告）
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 2. 運転日報 */}
          {activeTab === 'drive' && (
            <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
              <h2 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                運転日報
              </h2>

              <div className="grid grid-cols-2 gap-2 bg-slate-950 p-1.5 rounded-2xl border-2 border-slate-800">
                <button
                  type="button"
                  onClick={() => setDriveMode('start')}
                  className={`min-h-[3.625rem] py-2 px-2 text-xl sm:text-2xl font-black rounded-xl transition-all flex items-center justify-center text-center leading-tight tracking-wider ${
                    driveMode === 'start'
                      ? 'bg-blue-600 text-white shadow-md border-2 border-blue-300'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  ① 出発時
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDriveMode('finish');
                    fetchActiveDrives();
                  }}
                  className={`min-h-[3.625rem] py-2 px-2 text-xl sm:text-2xl font-black rounded-xl transition-all flex items-center justify-center text-center leading-tight tracking-wider ${
                    driveMode === 'finish'
                      ? 'bg-blue-600 text-white shadow-md border-2 border-blue-300'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  ② 帰社時
                </button>
              </div>

              {driveMode === 'start' ? (
                <div className="space-y-4 pt-1">
                  <div>
                    <label className="block text-lg font-black text-white mb-1.5 leading-snug">
                      使用車両 <span className="text-red-400">*</span>
                    </label>
                    <div className="space-y-2">
                      <select
                        value={vehicle}
                        onChange={(e) => setVehicle(e.target.value)}
                        className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 rounded-xl text-[max(16px,1.125rem)] font-black bg-white text-slate-950 focus:border-blue-600 shadow-inner"
                      >
                        {VEHICLE_OPTIONS.map((v) => (
                          <option key={v} value={v}>{v}</option>
                        ))}
                        <option value="その他">その他（手入力）</option>
                      </select>
                      {vehicle === 'その他' && (
                        <input
                          type="text"
                          placeholder="車両名を入力"
                          value={customVehicle}
                          onChange={(e) => setCustomVehicle(e.target.value)}
                          className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 bg-white rounded-xl text-[max(16px,1.125rem)] font-black text-slate-950 shadow-inner"
                          required
                        />
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-lg font-black text-white mb-1.5 leading-snug">
                      行先 <span className="text-red-400">*</span>
                    </label>
                    <div className="space-y-2">
                      <select
                        value={destination}
                        onChange={(e) => setDestination(e.target.value)}
                        className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 rounded-xl text-[max(16px,1.125rem)] font-black bg-white text-slate-950 focus:border-blue-600 shadow-inner"
                      >
                        {DESTINATION_OPTIONS.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                        <option value="その他">その他（手入力）</option>
                      </select>
                      {destination === 'その他' && (
                        <input
                          type="text"
                          placeholder="行先を入力"
                          value={customDestination}
                          onChange={(e) => setCustomDestination(e.target.value)}
                          className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 bg-white rounded-xl text-[max(16px,1.125rem)] font-black text-slate-950 shadow-inner"
                          required
                        />
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-slate-300 mb-1">同乗者（ある場合記入）</label>
                    <input
                      type="text"
                      value={passenger}
                      onChange={(e) => setPassenger(e.target.value)}
                      className="w-full min-h-[3.25rem] py-2 px-4 border-2 border-slate-300 bg-white text-slate-950 rounded-xl text-[max(16px,1.125rem)] font-bold focus:border-blue-600 shadow-inner"
                    />
                  </div>

                  <div>
                    <BigDateDisplay value={driveStart} onChange={manualDate('driveStart', setDriveStart)} />

                    <div className="flex justify-between items-baseline mb-1.5 mt-3">
                      <label className="text-lg font-black text-white leading-snug">
                        乗車時メーター (km) <span className="text-red-400">*</span>
                      </label>
                      <span className="text-xs font-bold text-slate-400">車のメーター値</span>
                    </div>
                    <input
                      type="number"
                      step="0.1"
                      inputMode="decimal"
                      required
                      value={startMeter}
                      onChange={(e) => setStartMeter(e.target.value)}
                      className={`w-full min-h-[4rem] py-2 px-4 text-3xl font-black border-2 rounded-xl font-mono shadow-inner ${
                        isStartMeterDecreased || isStartMeterDigitError
                          ? 'border-red-500 bg-red-100 text-red-950'
                          : isStartMeterGapLarge
                          ? 'border-amber-400 bg-amber-50 text-slate-950'
                          : 'border-slate-300 bg-white text-slate-950 focus:border-blue-600'
                      }`}
                    />
                  </div>

                  {fetchingLastMeter ? (
                    <div className="text-xs text-slate-400 italic">車両の過去メーターを参照中...</div>
                  ) : lastRecordedMeter !== null ? (
                    <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-xl text-sm flex justify-between items-center">
                      <span className="font-bold text-slate-300">前回最終記録:</span>
                      <span className="font-mono font-black text-xl text-white">{lastRecordedMeter.toLocaleString()} km</span>
                    </div>
                  ) : null}

                  {isStartMeterDecreased && (
                    <div className="p-3.5 bg-red-950 border-2 border-red-500 text-red-200 rounded-xl text-sm font-black animate-pulse leading-snug">
                      🚨 メーター逆行エラー：前回の最終記録（{lastRecordedMeter} km）より小さくなっています。
                    </div>
                  )}

                  {isStartMeterDigitError && !isStartMeterDecreased && (
                    <div className="p-3.5 bg-amber-950 border-2 border-amber-500 text-amber-200 rounded-xl text-sm font-black leading-snug">
                      ⚠️ 桁数違いの疑い：前回の記録（{lastRecordedMeter} km）と桁数が大きく異なります。
                    </div>
                  )}

                  {isStartMeterGapLarge && lastRecordedMeter !== null && (
                    <div className="p-3.5 bg-amber-950 border-2 border-amber-400 text-amber-200 rounded-xl text-sm font-black leading-snug">
                      ⚠️ 前回最終記録から <span className="text-amber-300 underline font-mono text-base">{(currentStartMeterNum - lastRecordedMeter).toFixed(1)} km</span> 空いています。送信時に確認画面が表示されます。
                    </div>
                  )}
                </div>
              ) : (
                (() => {
                  const currentDrive = activeDrives.find((d) => d.id === selectedDriveId);
                  const currentStartMeter = currentDrive ? Number(currentDrive.start_meter) : null;
                  const currentEndMeter = endMeter !== '' ? parseFloat(endMeter) : null;
                  const isMeterInvalid = currentStartMeter !== null && currentEndMeter !== null && currentEndMeter < currentStartMeter;
                  const calculatedDistance =
                    currentStartMeter !== null && currentEndMeter !== null && !isMeterInvalid
                      ? (currentEndMeter - currentStartMeter).toFixed(1)
                      : null;

                  return (
                    <div className="space-y-4 pt-1">
                      <div>
                        <div className="flex justify-between items-baseline mb-1.5 gap-1">
                          <label className="text-lg font-black text-white leading-snug">
                            完了する運行を選択 <span className="text-red-400">*</span>
                          </label>
                          {currentDrive && isNameMatch(currentDrive.staff_name, staffName) && (
                            <span className="text-xs font-black text-red-950 bg-red-300 px-2.5 py-1 rounded-md border-2 border-red-500 shadow-sm animate-pulse">
                              ✓ あなたの運行を自動選択中
                            </span>
                          )}
                        </div>

                        {activeDrives.length === 0 ? (
                          <div className="p-4 bg-slate-950 border-2 border-slate-800 text-base font-bold text-slate-400 text-center rounded-xl">
                            現在運行中のデータはありません
                          </div>
                        ) : (
                          <select
                            value={selectedDriveId}
                            onChange={(e) => setSelectedDriveId(e.target.value)}
                            className="w-full min-h-[3.625rem] py-2 px-3 border-4 border-red-500 bg-red-100 text-slate-950 rounded-2xl text-base sm:text-xl font-black shadow-xl outline-none focus:ring-4 focus:ring-red-300"
                          >
                            {activeDrives.map((d) => {
                              const isMine = isNameMatch(d.staff_name, staffName);
                              return (
                                <option key={d.id} value={d.id} className="font-black py-1">
                                  {isMine ? '★ ' : ''}{d.vehicle_name} ({d.staff_name}さん / 乗車: {d.start_meter} km / {formatDisplayJST(d.start_at)})
                                </option>
                              );
                            })}
                          </select>
                        )}
                        <p className="text-xs text-slate-400 mt-1">
                          ※後から一括記録する場合も、リストから自分の過去の出発データを選んで帰社完了できます。
                        </p>
                      </div>

                      <div>
                        <BigDateDisplay value={driveEnd} onChange={manualDate('driveEnd', setDriveEnd)} />

                        <div className="flex justify-between items-baseline mb-1.5 mt-3">
                          <label className="text-lg font-black text-white leading-snug">
                            降車時メーター (km) <span className="text-red-400">*</span>
                          </label>
                          {currentStartMeter !== null && (
                            <span className="text-xs font-bold text-slate-400">乗車時: {currentStartMeter} km</span>
                          )}
                        </div>
                        <input
                          type="number"
                          step="0.1"
                          inputMode="decimal"
                          required
                          value={endMeter}
                          onChange={(e) => setEndMeter(e.target.value)}
                          className={`w-full min-h-[4rem] py-2 px-4 text-3xl font-black border-2 rounded-xl font-mono shadow-inner ${
                            isMeterInvalid
                              ? 'border-red-500 bg-red-100 text-red-950'
                              : 'border-slate-300 bg-white text-slate-950 focus:border-blue-600'
                          }`}
                        />
                      </div>

                      {isMeterInvalid && (
                        <div className="p-3.5 bg-red-950 border-2 border-red-500 text-red-200 rounded-xl text-sm font-black animate-pulse leading-snug">
                          🚨 メーター逆行エラー：選択した運行の乗車時（{currentStartMeter} km）より小さくなっています。
                        </div>
                      )}

                      {calculatedDistance !== null && (
                        <div className="p-4 bg-emerald-950/80 border-2 border-emerald-400 text-emerald-200 rounded-xl text-base font-black flex justify-between items-center shadow-lg">
                          <span>走行距離（自動計算）:</span>
                          <span className="text-3xl font-mono font-black text-emerald-300">{calculatedDistance} km</span>
                        </div>
                      )}

                      <div>
                        <label className="block text-lg font-black text-white mb-1.5 leading-snug">給油（ある場合記入・ℓ）</label>
                        <input
                          type="number"
                          step="0.1"
                          inputMode="decimal"
                          value={refuelLiters}
                          onChange={(e) => setRefuelLiters(e.target.value)}
                          className="w-full min-h-[3.375rem] py-2 px-4 text-2xl font-black border-2 border-slate-300 bg-white text-slate-950 rounded-xl focus:border-blue-600 shadow-inner"
                        />
                      </div>

                      <div>
                        <label className="block text-sm font-bold text-slate-300 mb-1">特記事項・連絡事項</label>
                        <textarea
                          rows={2}
                          value={driveNotes}
                          onChange={(e) => setDriveNotes(e.target.value)}
                          placeholder="異常や連絡事項があれば記入"
                          className="w-full p-3.5 text-[max(16px,1.125rem)] border-2 border-slate-300 bg-white text-slate-950 rounded-xl focus:border-blue-600 shadow-inner"
                        />
                      </div>
                    </div>
                  );
                })()
              )}
            </div>
          )}

          {/* 3. 生魚加工衛生管理 */}
          {activeTab === 'fish' && (
            <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
              <h2 className="font-black text-2xl text-white border-l-8 border-emerald-600 pl-3">
                生魚加工衛生管理
              </h2>

              <BigDateDisplay value={fishDate} onChange={manualDate('fish', setFishDate)} />

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="text-lg sm:text-xl font-black text-white leading-snug">
                  健康状態 <span className="text-red-400">*</span>
                </div>
                <div className="text-xs text-slate-400 font-bold mb-2">発熱・下痢・嘔吐等の症状なし</div>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { label: '○ 良（異常なし）', val: '良' as const },
                    { label: '○ 否（要報告）', val: '否' as const },
                  ].map((btn) => (
                    <button
                      key={btn.val}
                      type="button"
                      onClick={() => setHealthStatus(btn.val)}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        healthStatus === btn.val
                          ? btn.val === '良'
                            ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                            : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="text-lg sm:text-xl font-black text-white leading-snug">
                  手洗い実施 <span className="text-red-400">*</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5 mt-2">
                  {[
                    { label: '○ 実施済み', val: '実施済み' as const },
                    { label: '○ 未実施', val: '未実施' as const },
                  ].map((btn) => (
                    <button
                      key={btn.val}
                      type="button"
                      onClick={() => setHandWashing(btn.val)}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        handWashing === btn.val
                          ? btn.val === '実施済み'
                            ? 'bg-blue-600 text-white border-blue-300 shadow-lg scale-[1.02]'
                            : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              {[
                { label: '商品確認', sub: '鮮度、品温、産地情報・複数ある場合もそれぞれ確認', val: productCheck, setter: setProductCheck, badSub: '上席に報告' },
                { label: '魚体洗浄', sub: '必ず真水で洗浄する事', val: fishWashing, setter: setFishWashing, badSub: '特記に説明' },
                { label: '作業温度', sub: '25℃以下での作業を', val: workTemp, setter: setWorkTemp, badSub: '特記に説明' },
                { label: '施設の衛生', sub: '手洗い設備・天井・壁・床・照明・整理整頓', val: facilityHygiene, setter: setFacilityHygiene, badSub: '特記に説明' },
                { label: '用具・備品の衛生', sub: '作業台・床・計量器・包丁・ノコギリ・ラップ等', val: toolsHygiene, setter: setToolsHygiene, badSub: '特記に説明' },
              ].map((item, idx) => (
                <div key={idx} className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    {item.label} <span className="text-red-400">*</span>
                  </div>
                  <div className="text-xs text-slate-400 font-bold mb-2 leading-tight">{item.sub}</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { label: '○ よい', val: 'よい' as const },
                      { label: `○ わるい (${item.badSub})`, val: 'わるい' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => item.setter(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          item.val === btn.val
                            ? btn.val === 'よい'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="flex justify-between items-baseline mb-1">
                  <label className="block text-sm font-bold text-slate-300">特記事項・連絡事項</label>
                  {(healthStatus === '否' || handWashing === '未実施' || productCheck === 'わるい' || fishWashing === 'わるい' || workTemp === 'わるい' || facilityHygiene === 'わるい' || toolsHygiene === 'わるい') && (
                    <span className="text-xs font-black text-red-300 bg-red-950 px-2 py-0.5 rounded border border-red-500 animate-pulse">
                      ※「わるい/否」があるため記入必須
                    </span>
                  )}
                </div>
                <textarea
                  id="fishNotesField"
                  rows={2}
                  value={fishNotes}
                  onChange={(e) => setFishNotes(e.target.value)}
                  placeholder="悪い・否の場合は内容と指示内容を必ず記入"
                  className={`w-full p-3.5 text-[max(16px,1.125rem)] border-2 rounded-xl bg-white text-slate-950 shadow-inner ${
                    (healthStatus === '否' || handWashing === '未実施' || productCheck === 'わるい' || fishWashing === 'わるい' || workTemp === 'わるい' || facilityHygiene === 'わるい' || toolsHygiene === 'わるい') && !fishNotes.trim()
                      ? 'border-red-500 bg-red-100'
                      : 'border-slate-300 focus:border-blue-600'
                  }`}
                />
              </div>
            </div>
          )}

          {/* 4. 小割加工衛生管理 */}
          {activeTab === 'kowari' && (
            <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
              <h2 className="font-black text-2xl text-white border-l-8 border-purple-600 pl-3">
                小割加工衛生管理
              </h2>

              <BigDateDisplay value={kowariDate} onChange={manualDate('kowari', setKowariDate)} />

              <div className="bg-slate-950 border-2 border-slate-800 p-4 rounded-2xl space-y-2.5">
                <div className="flex justify-between items-baseline gap-1">
                  <label className="text-lg font-black text-white leading-snug">
                    何をしますか？ <span className="text-red-400">*</span>
                  </label>
                  <span className="text-xs font-bold text-slate-400">
                    作業品目を選択
                  </span>
                </div>
                <div className="space-y-2">
                  <select
                    value={kowariItemType}
                    onChange={(e) => setKowariItemType(e.target.value)}
                    className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 rounded-xl text-[max(16px,1.125rem)] font-black bg-white text-slate-950 outline-none focus:border-blue-600 shadow-inner"
                  >
                    {KOWARI_ITEM_OPTIONS.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                    <option value="その他">その他（入力）</option>
                  </select>

                  {kowariItemType === 'その他' && (
                    <div className="pt-1">
                      <input
                        type="text"
                        placeholder="品名・作業内容を入力（例：ホタテ、いくら 等）"
                        value={customKowariItem}
                        onChange={(e) => setCustomKowariItem(e.target.value)}
                        className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 bg-white rounded-xl text-[max(16px,1.125rem)] font-black text-slate-950 outline-none shadow-inner"
                        required
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="text-lg sm:text-xl font-black text-white leading-snug">
                  健康状態 <span className="text-red-400">*</span>
                </div>
                <div className="text-xs text-slate-400 font-bold mb-2">発熱、下痢、嘔吐等の症状なし</div>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { label: '○ 良（異常なし）', val: '良' as const },
                    { label: '○ 否（要報告）', val: '否' as const },
                  ].map((btn) => (
                    <button
                      key={btn.val}
                      type="button"
                      onClick={() => setKowariHealthStatus(btn.val)}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        kowariHealthStatus === btn.val
                          ? btn.val === '良'
                            ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                            : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="text-lg sm:text-xl font-black text-white leading-snug">
                  手の衛生実施 <span className="text-red-400">*</span>
                </div>
                <div className="text-xs text-slate-400 font-bold mb-2">アルコール、手洗い</div>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { label: '○ 実施済み', val: '実施済み' as const },
                    { label: '○ 未実施', val: '未実施' as const },
                  ].map((btn) => (
                    <button
                      key={btn.val}
                      type="button"
                      onClick={() => setKowariHandHygiene(btn.val)}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        kowariHandHygiene === btn.val
                          ? btn.val === '実施済み'
                            ? 'bg-blue-600 text-white border-blue-300 shadow-lg scale-[1.02]'
                            : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              {[
                { label: '作業温度', sub: '25℃以下での作業を', val: kowariWorkTemp, setter: setKowariWorkTemp, badSub: '特記に説明' },
                { label: '施設の衛生', sub: '手洗い設備、天井、壁、照明', val: kowariFacilityHygiene, setter: setKowariFacilityHygiene, badSub: '特記に説明' },
                { label: '用具・備品の衛生', sub: '作業台、計量器、パック、ラップ、ポリ袋等', val: kowariToolsHygiene, setter: setKowariToolsHygiene, badSub: '特記に説明' },
                { label: '食品表示ラベル貼付', sub: 'アレルゲン表示を含む適正確認', val: kowariLabelCheck, setter: setKowariLabelCheck, badSub: '特記に説明' },
              ].map((item, idx) => (
                <div key={idx} className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    {item.label} <span className="text-red-400">*</span>
                  </div>
                  <div className="text-xs text-slate-400 font-bold mb-2 leading-tight">{item.sub}</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { label: '○ よい', val: 'よい' as const },
                      { label: `○ わるい (${item.badSub})`, val: 'わるい' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => item.setter(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          item.val === btn.val
                            ? btn.val === 'よい'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="flex justify-between items-baseline mb-1">
                  <label className="block text-sm font-bold text-slate-300">特記事項・連絡事項</label>
                  {(kowariHealthStatus === '否' || kowariHandHygiene === '未実施' || kowariWorkTemp === 'わるい' || kowariFacilityHygiene === 'わるい' || kowariToolsHygiene === 'わるい' || kowariLabelCheck === 'わるい') && (
                    <span className="text-xs font-black text-red-300 bg-red-950 px-2 py-0.5 rounded border border-red-500 animate-pulse">
                      ※「わるい/否」があるため記入必須
                    </span>
                  )}
                </div>
                <textarea
                  id="kowariNotesField"
                  rows={2}
                  value={kowariNotes}
                  onChange={(e) => setKowariNotes(e.target.value)}
                  placeholder="悪い・否の場合は内容と指示内容を必ず記入"
                  className={`w-full p-3.5 text-[max(16px,1.125rem)] border-2 rounded-xl bg-white text-slate-950 shadow-inner ${
                    (kowariHealthStatus === '否' || kowariHandHygiene === '未実施' || kowariWorkTemp === 'わるい' || kowariFacilityHygiene === 'わるい' || kowariToolsHygiene === 'わるい' || kowariLabelCheck === 'わるい') && !kowariNotes.trim()
                      ? 'border-red-500 bg-red-100'
                      : 'border-slate-300 focus:border-blue-600'
                  }`}
                />
              </div>
            </div>
          )}

          {/* 5. 退勤前温度管理 */}
          {activeTab === 'closing' && (
            <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
              <h2 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                退勤前温度管理
              </h2>

              <BigDateDisplay value={closingDate} onChange={manualDate('closing', setClosingDate)} />

              <TempInputRow
                label="本庫温度"
                target="マイナス20℃目安"
                value={closingMainTemp}
                onChange={setClosingMainTemp}
                base={-20}
                min={-40}
                max={0}
              />

              <TempInputRow
                label="2号室温度"
                target="マイナス20℃目安"
                value={closingRoom2Temp}
                onChange={setClosingRoom2Temp}
                base={-20}
                min={-40}
                max={0}
              />

              <div className="border-t-2 border-slate-800 pt-4">
                <label className="block text-sm font-bold text-slate-300 mb-1">特記事項・連絡事項</label>
                <textarea
                  rows={2}
                  value={closingNotes}
                  onChange={(e) => setClosingNotes(e.target.value)}
                  placeholder="特記事項があれば記入"
                  className="w-full p-3.5 text-[max(16px,1.125rem)] border-2 border-slate-300 bg-white text-slate-950 rounded-xl focus:border-blue-600 shadow-inner"
                />
              </div>
            </div>
          )}

          {/* 6. 保管庫,売場管理 */}
          {activeTab === 'temp' && (
            <div className="space-y-6">
              <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
                <h2 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                  保管庫温度管理
                </h2>
                <div className="p-3.5 bg-amber-950/80 border-2 border-amber-400 text-amber-200 text-sm font-bold rounded-xl leading-relaxed">
                  ⚠️ 全ての温度入力が必須です。「目安」ボタンで基準値を一発入力し、「↓」「↑」で1℃単位の微調整が可能です。
                </div>

                <BigDateDisplay value={tempDate} onChange={manualDate('temp', setTempDate)} />

                <TempInputRow
                  label="本庫温度"
                  target="マイナス20℃目安"
                  value={mainFreezerTemp}
                  onChange={setMainFreezerTemp}
                  base={-20}
                  min={-40}
                  max={0}
                />

                <TempInputRow
                  label="2号室温度"
                  target="マイナス20℃目安"
                  value={room2Temp}
                  onChange={setRoom2Temp}
                  base={-20}
                  min={-40}
                  max={0}
                />

                <TempInputRow
                  label="鮮魚庫温度"
                  target="マイナス1℃目安"
                  value={fishStorageTemp}
                  onChange={setFishStorageTemp}
                  base={-1}
                  min={-15}
                  max={15}
                />

                <TempInputRow
                  label="定温売場温度"
                  target="9℃以下目安"
                  value={constantFloorTemp}
                  onChange={setConstantFloorTemp}
                  base={8}
                  min={-5}
                  max={45}
                />

                <TempInputRow
                  label="売場温度（場内実測）"
                  target="場内実測"
                  value={floorTemp}
                  onChange={setFloorTemp}
                  base={18}
                  min={-5}
                  max={45}
                />
              </div>

              <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
                <h2 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                  保管庫・売場 衛生管理
                </h2>

                <div className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    保管庫 衛生・整頓状況 <span className="text-red-400">*</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 mt-2">
                    {[
                      { label: '○ よい', val: 'よい' as const },
                      { label: '○ わるい (特記に説明)', val: 'わるい' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => setStorageHygieneStatus(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          storageHygieneStatus === btn.val
                            ? btn.val === 'よい'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    太物売場（生魚加工ゾーン）衛生・整頓状況 <span className="text-red-400">*</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 mt-2">
                    {[
                      { label: '○ よい', val: 'よい' as const },
                      { label: '○ わるい (特記に説明)', val: 'わるい' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => setProcessingZoneStatus(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          processingZoneStatus === btn.val
                            ? btn.val === 'よい'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    売場 衛生・整頓状況 <span className="text-red-400">*</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 mt-2">
                    {[
                      { label: '○ よい', val: 'よい' as const },
                      { label: '○ わるい (特記に説明)', val: 'わるい' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => setFloorHygieneStatus(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          floorHygieneStatus === btn.val
                            ? btn.val === 'よい'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    害獣の痕跡 <span className="text-red-400">*</span>
                  </div>
                  <div className="text-xs text-slate-400 font-bold mb-2 leading-tight">ネズミ、鳥類他による汚れや商品破損</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { label: '○ 気になる所見なし', val: '気になる所見なし' as const },
                      { label: '○ 問題発生 (特記に説明)', val: '問題発生' as const },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => setPestEvidence(btn.val)}
                        className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                          pestEvidence === btn.val
                            ? btn.val === '気になる所見なし'
                              ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                              : 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                            : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border-t-2 border-slate-800 pt-4">
                  <div className="flex justify-between items-baseline mb-1">
                    <label className="block text-sm font-bold text-slate-300">特記事項・連絡事項</label>
                    {(storageHygieneStatus === 'わるい' || processingZoneStatus === 'わるい' || floorHygieneStatus === 'わるい' || pestEvidence === '問題発生') && (
                      <span className="text-xs font-black text-red-300 bg-red-950 px-2 py-0.5 rounded border border-red-500 animate-pulse">
                        ※「わるい/問題発生」があるため記入必須
                      </span>
                    )}
                  </div>
                  <textarea
                    id="tempNotesField"
                    rows={2}
                    value={tempNotes}
                    onChange={(e) => setTempNotes(e.target.value)}
                    placeholder="悪い・問題発生の際は内容を説明"
                    className={`w-full p-3.5 text-[max(16px,1.125rem)] border-2 rounded-xl bg-white text-slate-950 shadow-inner ${
                      (storageHygieneStatus === 'わるい' || processingZoneStatus === 'わるい' || floorHygieneStatus === 'わるい' || pestEvidence === '問題発生') && !tempNotes.trim()
                        ? 'border-red-500 bg-red-100'
                        : 'border-slate-300 focus:border-blue-600'
                    }`}
                  />
                </div>
              </div>
            </div>
          )}

          {/* 7. 荷物受入チェック */}
          {activeTab === 'receiving' && (
            <div className="bg-slate-900 p-5 rounded-3xl shadow-xl border-2 border-slate-700 space-y-5">
              <h2 className="font-black text-2xl text-white border-l-8 border-blue-600 pl-3">
                荷物受入チェック
              </h2>

              <BigDateDisplay value={receivingDate} onChange={manualDate('receiving', setReceivingDate)} />

              <div className="bg-slate-950 border-2 border-slate-800 p-4 rounded-2xl space-y-2.5">
                <div className="flex justify-between items-baseline gap-1">
                  <label className="text-lg font-black text-white leading-snug">
                    便名 <span className="text-red-400">*</span>
                  </label>
                  <span className="text-xs font-bold text-slate-400">
                    受入トラック・便を選択
                  </span>
                </div>
                <div className="space-y-2">
                  <select
                    value={selectedFlight}
                    onChange={(e) => setSelectedFlight(e.target.value)}
                    className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 rounded-xl text-[max(16px,1.125rem)] font-black bg-white text-slate-950 outline-none focus:border-blue-600 shadow-inner"
                  >
                    {flightOptions.map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                    <option value="その他">その他（直接文字入力）</option>
                  </select>

                  {flightOptions.some((f) => !DEFAULT_FLIGHT_OPTIONS.includes(f)) && (
                    <div className="pt-1">
                      <span className="text-xs font-bold text-slate-400 block mb-1">
                        追加した便名（タップで削除）：
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {flightOptions
                          .filter((f) => !DEFAULT_FLIGHT_OPTIONS.includes(f))
                          .map((customName) => (
                            <span
                              key={customName}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 border border-slate-600 rounded-lg text-xs font-bold text-slate-200"
                            >
                              <span>{customName}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const updated = flightOptions.filter((f) => f !== customName);
                                  setFlightOptions(updated);
                                  const customOnly = updated.filter((f) => !DEFAULT_FLIGHT_OPTIONS.includes(f));
                                  localStorage.setItem('custom_flight_options', JSON.stringify(customOnly));
                                  if (selectedFlight === customName) {
                                    setSelectedFlight(DEFAULT_FLIGHT_OPTIONS[0]);
                                  }
                                }}
                                className="text-slate-400 hover:text-red-400 active:text-red-500 font-black px-1"
                                title="この便名を候補から削除"
                              >
                                ✕
                              </button>
                            </span>
                          ))}
                      </div>
                    </div>
                  )}

                  {selectedFlight === 'その他' && (
                    <div className="space-y-1 pt-1">
                      <input
                        type="text"
                        placeholder="便名を入力（例：ヤマト便、4便、臨時便）"
                        value={customFlight}
                        onChange={(e) => setCustomFlight(e.target.value)}
                        className="w-full min-h-[3.375rem] py-2 px-4 border-2 border-slate-300 bg-white rounded-xl text-[max(16px,1.125rem)] font-black text-slate-950 outline-none shadow-inner"
                        required
                      />
                      <p className="text-xs text-sky-300 font-bold px-1 leading-tight">
                        ※入力して送信すると、次回からメニューの最後尾に自動追加されます。
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {[
                { label: '外観、包装に破損がないこと', sub: '箱潰れ・破れ・液漏れ等なし', val: pkgStatus, set: setPkgStatus },
                { label: '鮮度・においに問題がないこと', sub: '異臭・変色・ドリップ異常なし', val: freshnessStatus, set: setFreshnessStatus },
                { label: '輸送温度に問題がなかったこと（目視、触診）', sub: '保冷状態・品温の異常なし', val: transitTempStatus, set: setTransitTempStatus },
              ].map((item, idx) => (
                <div key={idx} className="border-t-2 border-slate-800 pt-4">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    {item.label} <span className="text-red-400">*</span>
                  </div>
                  <div className="text-xs text-slate-400 font-bold mb-2 leading-tight">{item.sub}</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => item.set('よい')}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        item.val === 'よい'
                          ? 'bg-emerald-600 text-white border-emerald-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      ○ よい（異常なし）
                    </button>
                    <button
                      type="button"
                      onClick={() => item.set('わるい')}
                      className={`min-h-[3.625rem] py-2 px-2 text-base font-black rounded-xl border-2 transition-all flex items-center justify-center text-center leading-tight ${
                        item.val === 'わるい'
                          ? 'bg-red-600 text-white border-red-300 shadow-lg scale-[1.02]'
                          : 'bg-blue-900/90 text-white border-blue-500 hover:bg-blue-800'
                      }`}
                    >
                      ○ わるい（要報告）
                    </button>
                  </div>
                </div>
              ))}

              <div className="border-t-2 border-slate-800 pt-4">
                <div className="flex justify-between items-baseline mb-1.5 gap-1">
                  <label className="text-sm font-bold text-slate-300">
                    特記事項・連絡事項
                  </label>
                  {(pkgStatus === 'わるい' || freshnessStatus === 'わるい' || transitTempStatus === 'わるい') && (
                    <span className="text-xs font-black text-red-300 bg-red-950 px-2 py-0.5 rounded border border-red-500">
                      ※「わるい」があるため記入必須
                    </span>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={receivingNotes}
                  onChange={(e) => setReceivingNotes(e.target.value)}
                  placeholder="「わるい」がある場合は、品名、担当営業名、具体的な破損・温度異常の状態、指示内容を必ず記入してください。"
                  className={`w-full p-3.5 text-[max(16px,1.125rem)] border-2 rounded-xl bg-white text-slate-950 shadow-inner ${
                    (pkgStatus === 'わるい' || freshnessStatus === 'わるい' || transitTempStatus === 'わるい') && !receivingNotes.trim()
                      ? 'border-red-500 bg-red-100'
                      : 'border-slate-300 focus:border-blue-600'
                  }`}
                />
              </div>
            </div>
          )}
            </div>
          </div>

          {dialogError && (
            <div className="p-4 bg-red-950 border-2 border-red-500 text-red-100 rounded-xl text-base font-bold flex items-center gap-2">
              <span className="text-2xl">⚠️</span>
              <span className="whitespace-pre-line">{dialogError}</span>
            </div>
          )}

          <div className="pt-3">
            {activeTab === 'alcohol' && (
              <p className="mb-2 text-center text-sm font-bold text-sky-200">
                📍 送信時に位置情報を確認します（事業所から{GEOFENCE_RADIUS_M}m以内のみ記録可）
              </p>
            )}
            <button
              id="final-submit"
              type="button"
              onClick={handleSubmit}
              disabled={
                submitting ||
                prechecking ||
                isCooldown ||
                (activeTab === 'drive' && driveMode === 'finish' && activeDrives.length === 0) ||
                (activeTab === 'drive' && driveMode === 'start' && (isStartMeterDecreased || isStartMeterDigitError))
              }
              className="w-full min-h-[4.25rem] py-4 px-4 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-black text-2xl rounded-2xl shadow-2xl transition-all disabled:opacity-40 tracking-wider flex items-center justify-center text-center leading-tight border-2 border-blue-400"
            >
              {geoChecking
                ? '📍 位置情報を確認中...'
                : submitting
                ? '送信中...'
                : prechecking
                ? '確認中...'
                : isCooldown
                ? '受付済（再送信防止中）'
                : activeTab === 'drive'
                ? driveMode === 'start'
                  ? '① 出発を記録する'
                  : '② 運行完了を記録する'
                : activeTab === 'alcohol'
                ? alcoholMode === 'start'
                  ? '① 出勤時 基本チェックを送信'
                  : isSettlingPastAlcohol
                  ? `${settlingDateLabel || '前回'}分 退勤時の記録を精算送信`
                  : '② 退勤時 基本チェックを送信'
                : activeTab === 'kowari'
                ? '小割加工チェックを送信'
                : activeTab === 'fish'
                ? '生魚加工チェックを送信'
                : activeTab === 'temp'
                ? '保管庫・売場管理チェックを送信'
                : activeTab === 'receiving'
                ? '荷物受入チェックを送信'
                : '送信する'}
            </button>
          </div>
        </form>
      </div>

      {checkerAttendanceAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              👤⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                確認者の確認
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                {checkerAttendanceAlert.statusType === 'already_finished' ? (
                  <>
                    確認者の<br />
                    <span className="text-amber-300 underline decoration-4 underline-offset-4">
                      {checkerAttendanceAlert.checkerName} さん
                    </span>
                    は<br />
                    すでに退勤済みです。<br />
                    間違いないですか？
                  </>
                ) : (
                  <>
                    確認者の<br />
                    <span className="text-amber-300 underline decoration-4 underline-offset-4">
                      {checkerAttendanceAlert.checkerName} さん
                    </span>
                    は<br />
                    出勤記録がありません。<br />
                    間違いないですか？
                  </>
                )}
              </div>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={executeAlcoholInsert}
                disabled={submitting}
                className="w-full min-h-[3.75rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide disabled:opacity-60"
              >
                {submitting ? (
                  <span>{geoChecking ? '📍 位置情報を確認中...' : '送信中...'}</span>
                ) : (
                  <>
                    <span>間違いない（送信する）</span>
                    <span>✓</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setCheckerAttendanceAlert(null)}
                className="w-full min-h-[3.125rem] bg-slate-800 hover:bg-slate-700 text-slate-200 font-black text-sm rounded-xl border border-slate-600 transition-all flex items-center justify-center"
              >
                確認者を選び直す（キャンセル）
              </button>
            </div>
          </div>
        </div>
      )}

      {startMeterGapConfirmAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              🚗⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                乗車時メーターの確認
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                前回最終記録より<br />
                <span className="text-amber-300 font-mono text-3xl sm:text-4xl underline decoration-4 underline-offset-4">
                  +{startMeterGapConfirmAlert.gapDistance} km
                </span>
                <br />
                空いています。<br />
                間違いないですか？
              </div>
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-700 text-xs font-bold text-slate-300 space-y-1">
                <div>前回最終記録: <span className="text-white font-mono">{startMeterGapConfirmAlert.lastMeter.toLocaleString()} km</span></div>
                <div>今回入力値: <span className="text-amber-300 font-mono">{startMeterGapConfirmAlert.currentMeter.toLocaleString()} km</span></div>
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                ※桁数の打ち間違いや、前回の記録漏れがないかご確認ください。
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={executeStartDrive}
                disabled={submitting}
                className="w-full min-h-[3.75rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide disabled:opacity-60"
              >
                <span>間違いない（出発を記録する）</span>
                <span>✓</span>
              </button>
              <button
                type="button"
                onClick={() => setStartMeterGapConfirmAlert(null)}
                className="w-full min-h-[3.125rem] bg-slate-800 hover:bg-slate-700 text-slate-200 font-black text-sm rounded-xl border border-slate-600 transition-all flex items-center justify-center"
              >
                数値を見直す（キャンセル）
              </button>
            </div>
          </div>
        </div>
      )}

      {missingStartForFinishAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              📋⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                出勤記録がありません
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                本日の「出勤時」の<br />
                記録がまだありません！
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                ※出勤記録がない状態では退勤時の記録はできません。先に「① 出勤時」の記録を行ってください。
              </p>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setMissingStartForFinishAlert(false);
                  applyAlcoholModeInternal('start');
                }}
                className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
              >
                <span>① 出勤時の入力へ戻る</span>
                <span>👉</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {missingStartAlcoholAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              📋⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                出勤時チェック未完了
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                本日の出勤時<br />
                アルコールチェックが<br />
                まだ記録されていません！
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                ※運転出発を記録する前に、基本チェック（出勤時）を行ってください。
              </p>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setMissingStartAlcoholAlert(false);
                  changeTab('alcohol');
                  applyAlcoholModeInternal('start');
                }}
                className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
              >
                <span>📋 出勤時チェックを入力する</span>
                <span>👉</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {vehicleUnfinishedAlert && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-amber-400 text-center text-white space-y-5">
            <div className="w-20 h-20 bg-slate-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-amber-400">
              🚗💬
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-amber-300 bg-amber-950 px-3 py-1 rounded-full border border-amber-500 inline-block">
                {vehicleUnfinishedAlert.vehicleName} の確認
              </div>
              <div className="text-xl sm:text-2xl font-black leading-snug tracking-wide text-white">
                前回使用した<br />
                <span className="text-amber-300 underline decoration-4 underline-offset-4">
                  {vehicleUnfinishedAlert.staffName} さん
                </span>
                の帰社時記録が<br />
                まだ行われていないようです。
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                （出発日時: {formatDisplayJST(vehicleUnfinishedAlert.startAt)}）
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={async () => {
                  const targetId = vehicleUnfinishedAlert.driveId;
                  setVehicleUnfinishedAlert(null);
                  setDriveMode('finish');
                  await fetchActiveDrives();
                  setSelectedDriveId(targetId);
                }}
                className="w-full min-h-[3.625rem] bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-black text-base sm:text-lg rounded-2xl shadow-xl border-2 border-blue-400 transition-all flex items-center justify-center gap-2"
              >
                <span>🚗 帰社時記録の画面へ移動する</span>
                <span>👉</span>
              </button>
              <button
                type="button"
                onClick={() => setVehicleUnfinishedAlert(null)}
                className="w-full min-h-[3.125rem] bg-slate-800 hover:bg-slate-700 text-slate-200 font-black text-sm rounded-xl border border-slate-600 transition-all flex items-center justify-center"
              >
                確認しました（このまま出発入力を続ける）
              </button>
            </div>
          </div>
        </div>
      )}

      {unsettledAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              ⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                未完了の記録があります
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                {unsettledAlert.message}
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                ※本日の記録を行う前に、{unsettledAlert.unsettledDateLabel || '前回'}の記録を完了させてください。
              </p>
            </div>

            <div className="pt-2">
              {unsettledAlert.type === 'drive' ? (
                <button
                  type="button"
                  onClick={() => {
                    const targetId = unsettledAlert.targetDriveId;
                    setUnsettledAlert(null);
                    changeTab('drive');
                    setDriveMode('finish');
                    if (targetId) setSelectedDriveId(targetId);
                  }}
                  className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-lg rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
                >
                  <span>🚗 {unsettledAlert.unsettledDateLabel || '前回'}の帰社メーターを入力する</span>
                  <span>👉</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const targetLabel = unsettledAlert.unsettledDateLabel || '前回';
                    const targetJst = unsettledAlert.defaultSettleJst || getNowJST();
                    setUnsettledAlert(null);
                    setIsSettlingPastAlcohol(true);
                    setSettlingDateLabel(targetLabel);
                    setSettlingDefaultJst(targetJst);
                    setSettlingStartId(unsettledAlert.settleStartId || '');
                    setSettlingStartIso(unsettledAlert.settleStartIso || '');
                    setAlcoholDate(targetJst);
                    changeTab('alcohol');
                    applyAlcoholModeInternal('finish');
                  }}
                  className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-lg rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
                >
                  <span>📋 {unsettledAlert.unsettledDateLabel || '前回'}の退勤時の記録を入力する</span>
                  <span>👉</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {drivePendingAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              🚗⚠️
            </div>

            <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
              運転日報の帰社記録をしてください！
            </div>

            <div className="p-3.5 bg-black border border-slate-700 rounded-xl text-sm font-bold text-slate-300">
              対象車両: <span className="text-amber-300 font-black">{drivePendingAlert.vehicleName}</span>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  const targetDriveId = drivePendingAlert.driveId;
                  setDrivePendingAlert(null);
                  changeTab('drive');
                  setDriveMode('finish');
                  setSelectedDriveId(targetDriveId);
                }}
                className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
              >
                <span>🚗 運転日報を開く</span>
                <span>👉</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {distanceConfirmAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              ⚠️
            </div>

            <div className="space-y-3">
              <div className="text-xs font-black text-red-300 bg-red-950 px-3 py-1 rounded-full border border-red-500 inline-block">
                長距離走行の確認
              </div>
              <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
                走行距離が<br />
                <span className="text-amber-300 font-mono text-3xl sm:text-4xl underline decoration-4 underline-offset-4">
                  {distanceConfirmAlert.calculatedDistance} km
                </span>
                <br />
                になっています。<br />
                間違いないですか？
              </div>
              <p className="text-xs font-bold text-slate-300 leading-relaxed pt-1">
                ※メーターの桁数や入力間違いがないかご確認ください。
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={executeFinishDrive}
                disabled={submitting}
                className="w-full min-h-[3.75rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide disabled:opacity-60"
              >
                <span>間違いない（送信する）</span>
                <span>✓</span>
              </button>
              <button
                type="button"
                onClick={() => setDistanceConfirmAlert(null)}
                className="w-full min-h-[3.125rem] bg-slate-800 hover:bg-slate-700 text-slate-200 font-black text-sm rounded-xl border border-slate-600 transition-all flex items-center justify-center"
              >
                数値を見直す（キャンセル）
              </button>
            </div>
          </div>
        </div>
      )}

      {duplicateAlcoholAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-red-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
              📋⚠️
            </div>

            <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
              {duplicateAlcoholAlert.isStart
                ? '本日の出勤時記録はすでに完了しています！'
                : '本日の退勤時記録はすでに完了しています！'}
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => setDuplicateAlcoholAlert(null)}
                className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-red-300 transition-all flex items-center justify-center gap-2 tracking-wide"
              >
                <span>確認しました（閉じる）</span>
                <span>✓</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {fullscreenAlert && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-sm w-full p-6 sm:p-8 shadow-2xl border-4 border-blue-500 text-center text-white space-y-6">
            <div className="w-20 h-20 bg-slate-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-blue-400">
              {fullscreenAlert.type === 'drive_start' ? '🚗' : '📋'}
            </div>

            <div className="text-2xl sm:text-3xl font-black leading-snug tracking-wide text-white">
              {fullscreenAlert.type === 'drive_start'
                ? '戻ってからの記録も忘れずに！'
                : '仕事終わりの記録も忘れずに！'}
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => setFullscreenAlert(null)}
                className="w-full min-h-[4rem] bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-black text-xl rounded-2xl shadow-xl border-2 border-blue-400 transition-all flex items-center justify-center gap-2 tracking-wide"
              >
                <span>了解しました（確認）</span>
                <span className="text-2xl">✓</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {notesRequiredAlert && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-3 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 rounded-3xl max-w-md w-full overflow-hidden shadow-2xl border-4 border-red-500 text-center text-white">
            <div className="bg-red-600 text-white py-3.5 px-4 font-black text-base tracking-wider flex items-center justify-center gap-2">
              <span className="text-2xl">🚨</span>
              <span>特記事項の記入が必要です！</span>
              <span className="text-2xl">🚨</span>
            </div>

            <div className="p-6 sm:p-8 space-y-5">
              <div className="w-20 h-20 bg-red-950 rounded-full flex items-center justify-center mx-auto text-4xl shadow-inner border-2 border-red-400">
                ✍️
              </div>

              <div className="space-y-2">
                <span className="text-xs font-black text-red-300 bg-red-950 border border-red-500 px-3 py-1 rounded-full">
                  {notesRequiredAlert.sectionName}
                </span>

                <div className="text-2xl sm:text-3xl font-black text-white tracking-tight leading-tight">
                  「わるい / 問題発生」の<br />
                  <span className="text-red-400 underline decoration-4 underline-offset-4">
                    具体的な状況
                  </span>
                  を記入してください
                </div>
              </div>

              <div className="bg-slate-950 p-4 rounded-2xl border-2 border-slate-700 text-left font-bold text-slate-200 text-sm leading-relaxed space-y-1">
                <div><b>対象項目:</b> <span className="text-amber-300">{notesRequiredAlert.badItemsText}</span></div>
                <div className="text-xs text-slate-400 pt-1 border-t border-slate-800">
                  ※原因・対応状況・指示内容などを特記事項欄に記録してから再度送信してください。
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    let targetId = 'tempNotesField';
                    if (activeTab === 'fish') targetId = 'fishNotesField';
                    if (activeTab === 'kowari') targetId = 'kowariNotesField';

                    setNotesRequiredAlert(null);
                    setTimeout(() => {
                      const el = document.getElementById(targetId);
                      if (el) {
                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        el.focus();
                      }
                    }, 100);
                  }}
                  className="w-full min-h-[4rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-xl rounded-2xl shadow-xl transition-all flex items-center justify-center gap-2 tracking-wide border-2 border-red-300"
                >
                  <span>特記事項を入力する</span>
                  <span>👉</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xl font-black bg-slate-950 text-white min-h-screen">読み込み中...</div>}>
      <ChecksheetForm />
    </Suspense>
  );
}