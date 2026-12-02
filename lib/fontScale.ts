// 入力画面の文字サイズ（4段階）。選んだサイズはその端末に記憶する。
//
// 画面の文字・余白・ボタンの大きさは基準サイズ（rem）に比例しているので、
// ルート要素の font-size を変えるだけで画面全体が同じ比率で拡大・縮小される。

export type FontScaleKey = 'small' | 'standard' | 'large' | 'xlarge';

export const FONT_SCALES: { key: FontScaleKey; label: string; scale: number }[] = [
  { key: 'small', label: '小', scale: 0.8 },
  { key: 'standard', label: '標準', scale: 0.9 },
  { key: 'large', label: '大', scale: 1.0 }, // 改修前の大きさ
  { key: 'xlarge', label: '特大', scale: 1.15 },
];

export const DEFAULT_FONT_SCALE: FontScaleKey = 'standard';
export const FONT_SCALE_STORAGE_KEY = 'checksheet-font-scale';

export const scaleOf = (key: string | null | undefined) =>
  (FONT_SCALES.find((s) => s.key === key) || FONT_SCALES.find((s) => s.key === DEFAULT_FONT_SCALE)!).scale;

export const loadFontScale = (): FontScaleKey => {
  try {
    const v = localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    if (v && FONT_SCALES.some((s) => s.key === v)) return v as FontScaleKey;
  } catch {}
  return DEFAULT_FONT_SCALE;
};

export const saveFontScale = (key: FontScaleKey) => {
  try {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, key);
  } catch {}
};

export const applyFontScale = (key: FontScaleKey) => {
  document.documentElement.style.fontSize = `${scaleOf(key) * 100}%`;
};

export const clearFontScale = () => {
  document.documentElement.style.fontSize = '';
};

// 画面が表示される前に文字サイズを反映するためのスクリプト（入力画面 "/" のときだけ）。
// layout.tsx の <head> に埋め込む。React の読み込みを待たずに実行されるので、表示のちらつきを防げる。
export const fontScaleBootScript = `(function(){try{
var p=location.pathname.replace(/\\/index\\.html$/,'/');if(p!=='/'&&p!=='')return;
var m=${JSON.stringify(Object.fromEntries(FONT_SCALES.map((s) => [s.key, s.scale])))};
var k=localStorage.getItem(${JSON.stringify(FONT_SCALE_STORAGE_KEY)});
var s=m[k]||m[${JSON.stringify(DEFAULT_FONT_SCALE)}];
document.documentElement.style.fontSize=(s*100)+'%';
}catch(e){}})();`;
