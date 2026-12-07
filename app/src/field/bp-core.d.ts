// The design's formatting helpers (bp-core.js). The app uses `roll`, which turns a figure's digits like a counter.
export const BP: {
  roll: (el: HTMLElement, text: string) => void;
  reducedMotion: boolean;
  fmt: Record<string, (...a: never[]) => string>;
};
