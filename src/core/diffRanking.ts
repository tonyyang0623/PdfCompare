import { getDiffColor } from './palette';
import type {
  DiffRegion,
  DiffSortMode,
  GlobalRankResult,
  NormalizedBox,
  PagePairMeta,
  RawPageDiff,
} from './types';

export function computeDiffScore(
  changedPixels: number,
  p90Intensity: number,
  mode: 'balanced' | 'contrast' = 'balanced',
): number {
  const safePx = Math.max(0, changedPixels);
  const weight = mode === 'contrast' ? Math.log2(safePx + 1) : Math.pow(safePx, 0.6);
  return weight * p90Intensity * p90Intensity;
}

export function comparePageOrder(
  a: Pick<RawPageDiff, 'pageIndex' | 'leftBox'>,
  b: Pick<RawPageDiff, 'pageIndex' | 'leftBox'>,
): number {
  if (a.pageIndex !== b.pageIndex) {
    return a.pageIndex - b.pageIndex;
  }
  const dy = a.leftBox.y - b.leftBox.y;
  if (Math.abs(dy) > 0.015) {
    return dy;
  }
  if (a.leftBox.x !== b.leftBox.x) {
    return a.leftBox.x - b.leftBox.x;
  }
  return dy;
}

function scoreFor(item: RawPageDiff, mode: 'balanced' | 'contrast'): number {
  if (item.kind !== 'diff') {
    return Math.max(1e9, item.changedPixels * 255);
  }
  return computeDiffScore(item.changedPixels, item.p90Intensity, mode);
}

export function sortAndRankDiffs(
  items: RawPageDiff[],
  sortMode: DiffSortMode = 'balanced',
): GlobalRankResult {
  if (sortMode === 'page-order') {
    const scored = items
      .map((item) => ({ item, score: scoreFor(item, 'balanced') }))
      .sort((a, b) => b.score - a.score || comparePageOrder(a.item, b.item));

    const ranked: DiffRegion[] = scored.map(({ item, score }, idx) => {
      const rank = idx + 1;
      return {
        ...item,
        score,
        rank,
        isTop10: rank <= 10,
        color: getDiffColor(rank),
      };
    });

    const allDiffs = ranked.sort((a, b) => comparePageOrder(a, b));
    return {
      allDiffs,
      top10Diffs: allDiffs.filter((d) => d.isTop10),
      totalCount: allDiffs.length,
    };
  }

  const scored = items
    .map((item) => ({ item, score: scoreFor(item, sortMode) }))
    .sort((a, b) => b.score - a.score || comparePageOrder(a.item, b.item));

  const allDiffs: DiffRegion[] = scored.map(({ item, score }, idx) => {
    const rank = idx + 1;
    return {
      ...item,
      score,
      rank,
      isTop10: rank <= 10,
      color: getDiffColor(rank),
    };
  });

  return {
    allDiffs,
    top10Diffs: allDiffs.slice(0, 10),
    totalCount: allDiffs.length,
  };
}

export function rankGlobalDiffs(
  pageDiffLists: RawPageDiff[][],
  pageMetas: PagePairMeta[],
  sortMode: DiffSortMode = 'balanced',
): GlobalRankResult {
  const combined: RawPageDiff[] = [];

  for (const list of pageDiffLists) {
    for (const item of list) {
      combined.push(item);
    }
  }

  // Extra unmatched pages count as 1 full-page diff with high score
  for (const meta of pageMetas) {
    if (meta.status === 'extra-left' || meta.status === 'extra-right') {
      const area =
        meta.status === 'extra-left'
          ? meta.leftWidth * meta.leftHeight
          : meta.rightWidth * meta.rightHeight;
      const fullBox: NormalizedBox = { x: 0, y: 0, w: 1, h: 1 };
      combined.push({
        id: `p${meta.pageIndex}-${meta.status}`,
        pageIndex: meta.pageIndex,
        kind: meta.status,
        leftBox: fullBox,
        rightBox: fullBox,
        alignedBox: fullBox,
        score: Math.max(1e9, area * 255),
        changedPixels: area,
        meanIntensity: 255,
        p90Intensity: 255,
      });
    }
  }

  return sortAndRankDiffs(combined, sortMode);
}
