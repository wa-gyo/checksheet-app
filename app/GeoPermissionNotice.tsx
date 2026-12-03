'use client';

// 位置情報が「許可しない」になっている人への案内（基本チェック画面に表示）

import React, { useEffect, useState } from 'react';
import { checkGeofence, queryGeoPermission, type GeoPermission } from '@/lib/geofence';

export default function GeoPermissionNotice({ forceDenied = false }: { forceDenied?: boolean }) {
  const [permission, setPermission] = useState<GeoPermission>('unknown');
  const [rechecking, setRechecking] = useState(false);
  const [recheckMsg, setRecheckMsg] = useState('');

  useEffect(() => {
    let status: PermissionStatus | undefined;
    const onChange = () => status && setPermission(status.state as GeoPermission);
    queryGeoPermission().then((r) => {
      setPermission(r.state);
      status = r.status;
      status?.addEventListener('change', onChange);
    });
    return () => status?.removeEventListener('change', onChange);
  }, []);

  // 許可状態が取れない端末でも、送信時に「許可されていません」となった場合は表示する
  const denied = permission === 'denied' || (forceDenied && permission !== 'granted');
  if (!denied) return null;

  const handleRecheck = async () => {
    setRechecking(true);
    setRecheckMsg('');
    const r = await queryGeoPermission();
    setPermission(r.state);
    const geo = await checkGeofence();
    setRechecking(false);
    if (geo.status !== 'unavailable') {
      setPermission('granted');
      return;
    }
    setRecheckMsg(geo.permissionDenied ? 'まだ位置情報がオフのままです。' : geo.reason || '位置情報を取得できませんでした');
  };

  return (
    <div className="p-4 bg-red-950 border-2 border-red-400 rounded-2xl shadow-xl space-y-3 text-white">
      <p className="text-lg sm:text-xl font-black text-red-200">⚠️ 位置情報をオンにしてください</p>
      <p className="text-sm sm:text-base font-bold text-slate-100 leading-relaxed">操作がわからないときは管理者にご相談ください。</p>

      <button
        type="button"
        onClick={handleRecheck}
        disabled={rechecking}
        className="w-full min-h-[3.125rem] bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-base rounded-xl border-2 border-red-300 disabled:opacity-60"
      >
        {rechecking ? '確認中...' : 'オンにしたので、もう一度確認する'}
      </button>
      {recheckMsg && <p className="text-sm font-black text-amber-300">{recheckMsg}</p>}
    </div>
  );
}
