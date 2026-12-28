export interface PageDimensions {
  width: number;
  height: number;
}

export interface PageSlotHeights {
  leftHeight: number | null;
  rightHeight: number | null;
  slotHeight: number;
}

export interface PageBlockMetric {
  top: number;
  height: number;
}

export function computePageSlotHeights(
  effectiveWidth: number,
  leftDims: PageDimensions | null,
  rightDims: PageDimensions | null,
): PageSlotHeights {
  const leftHeight =
    leftDims && leftDims.width > 0 && leftDims.height > 0
      ? Math.round(effectiveWidth * (leftDims.height / leftDims.width))
      : null;
  const rightHeight =
    rightDims && rightDims.width > 0 && rightDims.height > 0
      ? Math.round(effectiveWidth * (rightDims.height / rightDims.width))
      : null;
  const slotHeight =
    Math.max(leftHeight ?? 0, rightHeight ?? 0) ||
    Math.max(260, Math.round(effectiveWidth * 1.414));

  return { leftHeight, rightHeight, slotHeight };
}

export function computeSyncedScrollTop(
  srcScrollTop: number,
  srcMaxScroll: number,
  dstMaxScroll: number,
  srcBlocks: PageBlockMetric[],
  dstBlocks: PageBlockMetric[],
): number {
  if (dstMaxScroll <= 0 || srcMaxScroll <= 0 || srcScrollTop <= 0) {
    return 0;
  }

  if (srcBlocks.length === 0 || srcBlocks.length !== dstBlocks.length) {
    return Math.max(0, Math.min(dstMaxScroll, (srcScrollTop / srcMaxScroll) * dstMaxScroll));
  }

  const anchors: Array<{ src: number; dst: number }> = [{ src: 0, dst: 0 }];

  for (let i = 0; i < srcBlocks.length; i++) {
    const sTop = Math.max(0, srcBlocks[i].top);
    const dTop = Math.max(0, dstBlocks[i].top);
    const sBot = sTop + Math.max(0, srcBlocks[i].height);
    const dBot = dTop + Math.max(0, dstBlocks[i].height);

    if (sTop > anchors[anchors.length - 1].src) {
      anchors.push({ src: sTop, dst: dTop });
    }
    if (sBot > anchors[anchors.length - 1].src) {
      anchors.push({ src: sBot, dst: dBot });
    }
  }

  if (srcMaxScroll > anchors[anchors.length - 1].src) {
    anchors.push({ src: srcMaxScroll, dst: dstMaxScroll });
  }

  const last = anchors[anchors.length - 1];
  let mapped: number;

  if (srcScrollTop >= last.src) {
    mapped = last.dst;
  } else {
    mapped = 0;
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (srcScrollTop >= a.src && srcScrollTop <= b.src) {
        const t = b.src > a.src ? (srcScrollTop - a.src) / (b.src - a.src) : 0;
        mapped = a.dst + t * (b.dst - a.dst);
        break;
      }
    }
  }

  return Math.max(0, Math.min(dstMaxScroll, mapped));
}
