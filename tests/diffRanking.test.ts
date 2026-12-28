import { describe, expect, it } from 'vitest';
import {
  comparePageOrder,
  computeDiffScore,
  rankGlobalDiffs,
  sortAndRankDiffs,
} from '../src/core/diffRanking';
import type { PagePairMeta, RawPageDiff } from '../src/core/types';

function makeDiff(overrides: Partial<RawPageDiff> & { id: string }): RawPageDiff {
  const changedPixels = overrides.changedPixels ?? 100;
  const p90Intensity = overrides.p90Intensity ?? 200;
  const meanIntensity = overrides.meanIntensity ?? p90Intensity * 0.8;
  const box = overrides.leftBox ?? { x: 0.1, y: 0.1, w: 0.1, h: 0.03 };
  return {
    pageIndex: 0,
    kind: 'diff',
    leftBox: box,
    rightBox: box,
    alignedBox: box,
    score: computeDiffScore(changedPixels, p90Intensity, 'balanced'),
    changedPixels,
    meanIntensity,
    p90Intensity,
    ...overrides,
  };
}

describe('diffRanking', () => {
  it('balanced mode uses sublinear area weighting and P90 contrast^2', () => {
    const hugeFaint = makeDiff({ id: 'huge-faint', changedPixels: 5000, p90Intensity: 65 });
    const crispSmall = makeDiff({ id: 'crisp-small', changedPixels: 120, p90Intensity: 245 });
    const hugeStrong = makeDiff({ id: 'huge-strong', changedPixels: 10000, p90Intensity: 240 });
    const tinySpeck = makeDiff({ id: 'tiny-speck', changedPixels: 20, p90Intensity: 90 });

    const extraMeta: PagePairMeta[] = [
      {
        pageIndex: 1,
        status: 'extra-right',
        leftWidth: 0,
        leftHeight: 0,
        rightWidth: 1241,
        rightHeight: 1754,
        alignment: null,
      },
    ];

    const result = rankGlobalDiffs(
      [[hugeFaint, crispSmall, hugeStrong, tinySpeck]],
      extraMeta,
      'balanced',
    );
    const ids = result.allDiffs.map((d) => d.id);

    expect(ids[0]).toBe('p1-extra-right');
    expect(ids[1]).toBe('huge-strong');
    expect(ids.indexOf('crisp-small')).toBeLessThan(ids.indexOf('huge-faint'));
    expect(ids[ids.length - 1]).toBe('tiny-speck');
  });

  it('contrast mode prioritizes crisp high-contrast edits over large medium-contrast blocks', () => {
    const largeMedium = makeDiff({ id: 'large-medium', changedPixels: 5000, p90Intensity: 140 });
    const crispSmall = makeDiff({ id: 'crisp-small', changedPixels: 120, p90Intensity: 250 });

    const balanced = sortAndRankDiffs([largeMedium, crispSmall], 'balanced');
    const contrast = sortAndRankDiffs([largeMedium, crispSmall], 'contrast');

    expect(balanced.allDiffs[0].id).toBe('large-medium');
    expect(contrast.allDiffs[0].id).toBe('crisp-small');
    expect(contrast.allDiffs[0].rank).toBe(1);
    expect(contrast.allDiffs[1].rank).toBe(2);
  });

  it('page-order mode sorts by page, y (with row tolerance), and x while preserving canonical impact rank', () => {
    const items: RawPageDiff[] = [
      makeDiff({
        id: 'p1-bottom',
        pageIndex: 1,
        changedPixels: 10000,
        p90Intensity: 250,
        leftBox: { x: 0.1, y: 0.7, w: 0.1, h: 0.03 },
      }),
      makeDiff({
        id: 'p0-row-right',
        pageIndex: 0,
        changedPixels: 40,
        p90Intensity: 120,
        leftBox: { x: 0.6, y: 0.2, w: 0.1, h: 0.03 },
      }),
      makeDiff({
        id: 'p0-row-left',
        pageIndex: 0,
        changedPixels: 200,
        p90Intensity: 220,
        leftBox: { x: 0.1, y: 0.208, w: 0.1, h: 0.03 },
      }),
      makeDiff({
        id: 'p0-top',
        pageIndex: 0,
        changedPixels: 500,
        p90Intensity: 200,
        leftBox: { x: 0.4, y: 0.05, w: 0.1, h: 0.03 },
      }),
    ];

    expect(comparePageOrder(items[2], items[1])).toBeLessThan(0);

    const balanced = sortAndRankDiffs(items, 'balanced');
    const canonicalById = new Map(balanced.allDiffs.map((d) => [d.id, d]));

    const ordered = sortAndRankDiffs(items, 'page-order');
    expect(ordered.allDiffs.map((d) => d.id)).toEqual([
      'p0-top',
      'p0-row-left',
      'p0-row-right',
      'p1-bottom',
    ]);

    for (const d of ordered.allDiffs) {
      const ref = canonicalById.get(d.id)!;
      expect(d.rank).toBe(ref.rank);
      expect(d.isTop10).toBe(ref.isTop10);
      expect(d.color).toBe(ref.color);
      expect(d.score).toBe(ref.score);
    }
    expect(ordered.top10Diffs.length).toBe(4);
  });
});
