export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type AlignmentMethod = 'identity' | 'orb-affine' | 'orb-homography' | 'translation';

export interface AlignmentInfo {
  method: AlignmentMethod;
  dx: number;
  dy: number;
  angleDeg: number;
  scale: number;
  nccBefore: number;
  nccAfter: number;
  inliers: number;
  applied: boolean;
}

export type DiffKind = 'diff' | 'extra-left' | 'extra-right';

export type DiffSource = 'visual' | 'text';

export type TextChangeType = 'insert' | 'delete' | 'replace';

export type PageHybridStatus = 'off' | 'active' | 'fallback-no-text';

export interface PageTextToken {
  text: string;
  box: NormalizedBox;
  lineIndex: number;
  blockIndex: number;
}

export interface PageTextData {
  pageIndex: number;
  tokens: PageTextToken[];
  charCount: number;
}

export type DiffSortMode = 'balanced' | 'contrast' | 'page-order';

export interface RawPageDiff {
  id: string;
  pageIndex: number;
  kind: DiffKind;
  leftBox: NormalizedBox;
  rightBox: NormalizedBox;
  alignedBox: NormalizedBox;
  score: number;
  changedPixels: number;
  meanIntensity: number;
  p90Intensity: number;
  source?: DiffSource;
  textChangeType?: TextChangeType;
  leftText?: string;
  rightText?: string;
}

export interface DiffRegion extends RawPageDiff {
  rank: number;
  isTop10: boolean;
  color: string;
}

export type CompareDpi = 150 | 200 | 300;

export interface CompareParams {
  dpi: CompareDpi;
  sensitivity: number; // 0..100, higher = more sensitive
  mergeDistance: number; // 0.4..2.2, multiplier for anisotropic dilation
  hybridMode: boolean; // opt-in text-layer + visual CV hybrid mode
}

export const DEFAULT_COMPARE_PARAMS: CompareParams = {
  dpi: 150,
  sensitivity: 50,
  mergeDistance: 1.0,
  hybridMode: false,
};

export interface PageRenderResult {
  pageIndex: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface PagePairMeta {
  pageIndex: number;
  status: 'matched' | 'extra-left' | 'extra-right';
  leftWidth: number;
  leftHeight: number;
  rightWidth: number;
  rightHeight: number;
  alignment: AlignmentInfo | null;
  hybridStatus?: PageHybridStatus;
  reflowSuppressedCount?: number;
}

export interface GlobalRankResult {
  allDiffs: DiffRegion[];
  top10Diffs: DiffRegion[];
  totalCount: number;
}

export interface CropComparisonData {
  width: number;
  height: number;
  leftRgba: Uint8ClampedArray;
  rightAlignedRgba: Uint8ClampedArray;
  diffOverlayRgba: Uint8ClampedArray;
}

export type PdfSide = 'left' | 'right';

export type LoadPdfResult =
  | { status: 'ok'; pageCount: number }
  | { status: 'password-required' }
  | { status: 'password-invalid' };
