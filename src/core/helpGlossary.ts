import type { AlignmentInfo, PageHybridStatus } from './types';

export interface HelpTopic {
  title: string;
  summary: string;
  bullets?: Array<{ label: string; text: string }>;
  tip?: string;
}

export const HELP_TOPICS = {
  dpi: {
    title: '解析度（DPI）',
    summary: '決定每頁轉成點陣圖進行配準與差異比對的精細程度。變更後會重新渲染所有頁面並重算對齊。',
    bullets: [
      { label: '150 DPI（預設）', text: '速度最快、記憶體用量低，適合多數合約與文件校對。' },
      { label: '200 / 300 DPI', text: '對小字、細線與印章邊緣更精準，但處理時間較長。' },
      {
        label: '數值影響',
        text: '相同改動在 300 DPI 下的「px 差異」約為 150 DPI 的 4 倍，跨解析度不宜直接比較 px 數。',
      },
    ],
  },
  sensitivity: {
    title: '敏感度（10–95）',
    summary: '控制雙向灰階包絡差的判定門檻，數值越高越容易偵測細微差異。調整後會直接用快取圖重算，不需重新配準。',
    bullets: [
      {
        label: '門檻換算',
        text: '純數位預設（50）約為 37、掃描變形預設約為 51；數值越高門檻越低，最低鎖定在 14。',
      },
      {
        label: '暈邊過濾連動',
        text: '敏感度超過 55 時，會同步放寬掃描字形粗細／暈邊的 NCC 拒絕門檻（0.78 → 最高 0.90）。',
      },
      {
        label: '飽和提醒',
        text: '純數位 PDF 在敏感度 ≥ 86 時已達門檻下限 14，再往上拉對灰階門檻不會有額外變化。',
      },
    ],
    tip: '掃描件若出現大量殘差雜點，可往下調低；想抓淡色標記或細微改動可往上調高。',
  },
  mergeDistance: {
    title: '合併距離（0.4x–2.2x）',
    summary: '調整非等向形態學膨脹的倍率，決定相鄰多近的差異像素會被聚成同一個標記框。只影響分群，不會讓單一孤立框變胖。',
    bullets: [
      {
        label: '方向設計',
        text: '水平合併距離大於垂直（1.0x 在紙面上約 3.4 × 2.0 mm），方便把同行改動合成一框、不同行分開。',
      },
      { label: '調小（0.4x–0.8x）', text: '切得更細，每個錯字或符號會各自獨立成框。' },
      { label: '調大（1.3x–2.2x）', text: '把整句或相鄰多行併成大區塊，減少框數但會改變 Top 10 排序。' },
    ],
    tip: '掃描件調太大時，跨多行的局部非線性變形較難用單一平移抵銷，建議維持 0.8x–1.2x。',
  },
  sortMode: {
    title: '差異排序方式',
    summary: '決定右側／側邊欄清單的排列順序。切換模式只會即時重排，不會重跑影像比對。',
    bullets: [
      {
        label: '綜合影響',
        text: '依「面積^0.6 × P90 反差²」排序，避免大面積淡色區塊完全壟斷前幾名，兼顧段落改寫與實字差異。',
      },
      {
        label: '反差優先',
        text: '依「log₂(面積+1) × P90 反差²」排序，大幅降低面積權重，優先浮出高反差小字／數字／金額改動。',
      },
      {
        label: '頁碼順序',
        text: '依頁碼、由上而下（1.5% 同行容差）、由左而右逐項核對；會保留原「綜合影響」的 #編號 與顏色，並自動展開 #11+。',
      },
    ],
  },
  metrics: {
    title: '排行清單與數值指標',
    summary: '系統會彙整全文差異，將最重要的前 10 處標示為醒目實線框，其餘歸入淡灰虛線框。',
    bullets: [
      {
        label: '前 10 大 / #11+',
        text: '缺頁或多出的整頁固定優先排名；開啟「#11+」可檢視第 11 名以後的所有差異。',
      },
      {
        label: 'px 差異',
        text: '在目前 DPI 下通過門檻與去噪後實際存活的差異像素數，不是整個外框矩形的寬×高面積。',
      },
      {
        label: 'P90 反差',
        text: '差異像素強度的第 90 百分位（0–255），可避免被文字邊緣抗鋸齒稀釋，更容易區分實字竄改與淡色暈邊。',
      },
    ],
  },
  inspectorModes: {
    title: '局部放大檢視模式',
    summary: '顯示已完成配準對齊的局部高畫質裁切圖，協助快速確認細微改動是否為真實內容差異。',
    bullets: [
      { label: '左右並排', text: '同時對照左側原始畫面與右側已配準畫面。' },
      { label: '滑桿擦除', text: '左右拖曳中線滑桿，即時比對筆畫是否重合或增刪。' },
      { label: '閃爍疊圖', text: '約每 0.5 秒自動在左右畫面間切換，對位移與漏字特別敏感。' },
      {
        label: '紅藍差異圖',
        text: '紅色＝右側新增墨水、藍色＝左側移除墨水、淡灰＝兩側相近背景。',
      },
    ],
    tip: '可用鍵盤 ← / → 快速切換上下一個差異，按 Esc 關閉視窗。',
  },
  hybridMode: {
    title: '混合比對模式（文字層＋影像）',
    summary:
      '預設關閉（純影像比對）。開啟後會先讀取數位 PDF 的文字層進行字詞級比對，濾除因增刪字元造成的段落重排與換行位移，再由影像引擎補抓圖片、印章、表格線與格式差異。',
    bullets: [
      {
        label: '解決重排誤報',
        text: '段落中增刪一個字造成後續每行位移時，只會標出實際增刪改的字詞，不會把整段或每行都判成差異。',
      },
      {
        label: '保留視覺偵測',
        text: '未位移文字上的印章、底線、刪除線、高亮與圖片／框線改動，仍由影像比對引擎完整保留。',
      },
      {
        label: '掃描件自動退回',
        text: '任一側若無嵌入文字層（如純掃描 PDF），該頁會自動退回純影像比對。',
      },
      {
        label: '單頁比對範圍',
        text: '以配對的單頁為單位進行文字比對；若重排將文字推擠至下一頁，跨頁邊界處仍會標示差異。',
      },
    ],
    tip: '校對數位合約或長段落文件時建議開啟；若需逐像素確認換行位置與版面排版是否完全一致，請保持關閉。',
  },
} satisfies Record<string, HelpTopic>;

export function buildHybridPageHelpTopic(
  status: PageHybridStatus,
  reflowSuppressedCount: number,
): HelpTopic {
  if (status === 'fallback-no-text') {
    return {
      title: '本頁退回純影像比對',
      summary:
        '左側或右側頁面缺乏足夠的嵌入文字層（例如純掃描影像 PDF），因此本頁已自動退回純影像比對模式。',
      bullets: [
        {
          label: '比對方式',
          text: '直接使用配準後的雙向灰階包絡差與形態學分群偵測所有視覺差異。',
        },
      ],
    };
  }

  return {
    title: '本頁已啟用混合比對',
    summary:
      '本頁已結合 MuPDF 文字層字詞比對與 OpenCV 影像比對，只標出實質文字增刪改與非重排的視覺差異。',
    bullets: [
      {
        label: '已濾除重排字詞',
        text:
          reflowSuppressedCount > 0
            ? `共略過 ${reflowSuppressedCount.toLocaleString()} 個內容相同但位置移動的字詞／詞彙。`
            : '本頁未偵測到內容相同但位置移動的重排文字。',
      },
      {
        label: '視覺差異保留',
        text: '未移動文字上的印章、底線、高亮與圖片／表格線變化仍由影像引擎保留偵測。',
      },
    ],
  };
}

export function buildAlignmentHelpTopic(alignment: AlignmentInfo): HelpTopic {
  if (!alignment.applied) {
    return {
      title: '已像素對齊',
      summary: '左右兩頁的版面位置與比例已幾乎完全重合，無需進行旋轉、縮放或透視校正，直接以原座標進行比對。',
      bullets: [
        { label: '初始對齊度 NCC', text: alignment.nccBefore.toFixed(3) },
      ],
    };
  }

  const methodLabel =
    alignment.method === 'orb-homography'
      ? 'Homography 透視校正（修正掃描歪斜與梯形變形）'
      : alignment.method === 'orb-affine'
        ? 'Affine 仿射校正（修正平移、旋轉與縮放）'
        : '平移對齊（修正整體水平／垂直偏移）';

  const bullets: Array<{ label: string; text: string }> = [
    { label: '校正方式', text: methodLabel },
    { label: '偵測角度', text: `${alignment.angleDeg.toFixed(2)}°` },
    { label: '縮放比例', text: `${alignment.scale.toFixed(3)}x` },
    {
      label: '對齊度 NCC',
      text: `${alignment.nccBefore.toFixed(3)} → ${alignment.nccAfter.toFixed(3)}`,
    },
  ];
  if (alignment.inliers > 0) {
    bullets.push({ label: '特徵點內點數', text: alignment.inliers.toLocaleString() });
  }

  return {
    title: '已自動配準對齊',
    summary: '系統已自動將右側頁面校正至左側頁面的座標系，消除掃描歪斜、位移與輕微縮放造成的誤報。',
    bullets,
  };
}
