import { describe, expect, it } from 'vitest';
import { computePageSlotHeights, computeSyncedScrollTop } from '../src/core/scrollSync';

describe('scrollSync helpers', () => {
  describe('computePageSlotHeights', () => {
    it('returns matching heights for identical aspect-ratio pages', () => {
      const res = computePageSlotHeights(
        760,
        { width: 1000, height: 1414 },
        { width: 1000, height: 1414 },
      );
      expect(res.leftHeight).toBe(1075);
      expect(res.rightHeight).toBe(1075);
      expect(res.slotHeight).toBe(1075);
    });

    it('reserves exact right page height when left page is missing', () => {
      const res = computePageSlotHeights(760, null, { width: 1000, height: 1400 });
      expect(res.leftHeight).toBeNull();
      expect(res.rightHeight).toBe(1064);
      expect(res.slotHeight).toBe(1064);
    });

    it('reserves exact left page height when right page is missing', () => {
      const res = computePageSlotHeights(600, { width: 800, height: 1000 }, null);
      expect(res.leftHeight).toBe(750);
      expect(res.rightHeight).toBeNull();
      expect(res.slotHeight).toBe(750);
    });

    it('equalizes slotHeight to max height while preserving individual heights for different aspect ratios', () => {
      const res = computePageSlotHeights(
        700,
        { width: 1000, height: 1400 }, // portrait -> 980
        { width: 1400, height: 1000 }, // landscape -> 500
      );
      expect(res.leftHeight).toBe(980);
      expect(res.rightHeight).toBe(500);
      expect(res.slotHeight).toBe(980);
    });

    it('returns a positive fallback height when both dimensions are missing', () => {
      const res = computePageSlotHeights(500, null, null);
      expect(res.leftHeight).toBeNull();
      expect(res.rightHeight).toBeNull();
      expect(res.slotHeight).toBeGreaterThanOrEqual(260);
      expect(res.slotHeight).toBe(Math.round(500 * 1.414));
    });
  });

  describe('computeSyncedScrollTop', () => {
    it('tracks 1:1 across equalized page blocks including missing-page slots', () => {
      const blocks = [
        { top: 18, height: 1000 },
        { top: 1042, height: 1000 },
        { top: 2066, height: 1000 },
      ];
      const maxScroll = 2500;
      expect(computeSyncedScrollTop(0, maxScroll, maxScroll, blocks, blocks)).toBe(0);
      expect(computeSyncedScrollTop(1042, maxScroll, maxScroll, blocks, blocks)).toBe(1042);
      expect(computeSyncedScrollTop(1542, maxScroll, maxScroll, blocks, blocks)).toBe(1542);
      expect(computeSyncedScrollTop(maxScroll, maxScroll, maxScroll, blocks, blocks)).toBe(
        maxScroll,
      );
    });

    it('aligns page tops and midpoints without global ratio drift when block heights differ', () => {
      const srcBlocks = [
        { top: 18, height: 1000 },
        { top: 1042, height: 1000 },
        { top: 2066, height: 1000 },
      ];
      const dstBlocks = [
        { top: 18, height: 1000 },
        { top: 1042, height: 1000 },
        { top: 2066, height: 288 },
      ];
      const srcMax = 2500;
      const dstMax = 1788;

      // Page 1 top and midpoint stay exact
      expect(computeSyncedScrollTop(18, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(18);
      expect(computeSyncedScrollTop(518, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(518);

      // Page 2 top and midpoint stay exact (global ratio would have shifted to ~745)
      expect(computeSyncedScrollTop(1042, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(1042);
      expect(computeSyncedScrollTop(1542, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(1542);

      // Scrolling past shorter side's max clamps cleanly to dstMax
      expect(computeSyncedScrollTop(2400, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(dstMax);
      expect(computeSyncedScrollTop(srcMax, srcMax, dstMax, srcBlocks, dstBlocks)).toBe(dstMax);
    });

    it('interpolates smoothly across gaps between page blocks', () => {
      const srcBlocks = [
        { top: 20, height: 100 },
        { top: 160, height: 100 }, // 40px gap
      ];
      const dstBlocks = [
        { top: 20, height: 200 },
        { top: 260, height: 100 }, // 40px gap
      ];
      // Midpoint of gap on src: 120 + 20 = 140 -> midpoint of gap on dst: 220 + 20 = 240
      expect(computeSyncedScrollTop(140, 300, 400, srcBlocks, dstBlocks)).toBe(240);
    });

    it('handles boundaries and falls back to clamped ratio when blocks are empty or mismatched', () => {
      const blocks = [{ top: 10, height: 100 }];
      expect(computeSyncedScrollTop(-20, 500, 500, blocks, blocks)).toBe(0);
      expect(computeSyncedScrollTop(100, 0, 500, blocks, blocks)).toBe(0);
      expect(computeSyncedScrollTop(100, 500, 0, blocks, blocks)).toBe(0);

      // Empty blocks fallback
      expect(computeSyncedScrollTop(250, 1000, 500, [], [])).toBe(125);
      // Mismatched block counts fallback
      expect(computeSyncedScrollTop(250, 1000, 500, blocks, [])).toBe(125);
    });
  });
});
