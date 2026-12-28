export const TOP10_COLORS: readonly string[] = [
  '#E53935', // #1 Red
  '#1E88E5', // #2 Blue
  '#FB8C00', // #3 Orange
  '#8E24AA', // #4 Purple
  '#00897B', // #5 Teal
  '#D81B60', // #6 Magenta
  '#43A047', // #7 Green
  '#FDD835', // #8 Amber/Yellow
  '#3949AB', // #9 Indigo
  '#6D4C41', // #10 Brown
] as const;

export const OVERFLOW_DIFF_COLOR = '#64748B';

export function getDiffColor(rank: number): string {
  if (rank >= 1 && rank <= TOP10_COLORS.length) {
    return TOP10_COLORS[rank - 1];
  }
  return OVERFLOW_DIFF_COLOR;
}

export function getBadgeTextColor(rank: number): string {
  // #8 Yellow needs dark text for contrast
  return rank === 8 ? '#111827' : '#FFFFFF';
}
