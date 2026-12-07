// Types for the chart copied from the design (field.js). See the header of field.js for what each call does.
import type { FieldMarket } from '../ui/model.ts';

export type RangeIdx = [number, number];
export type ChangeReason = 'drag' | 'key' | 'tap' | 'api' | 'price';

export interface FieldOptions {
  market: FieldMarket;
  range?: RangeIdx;
  beam?: { canvas: HTMLCanvasElement; source: (pageWidth: number) => { x: number; y: number } };
  avoid?: () => (Element | null)[];
  onChange?: (range: RangeIdx, why: ChangeReason) => void;
  onCommit?: (range: RangeIdx) => void;
}

export class FloodlightField {
  constructor(root: HTMLElement, opts: FieldOptions);
  /** The curve as SVG paths for a w × h box: usable on the server, for the first paint and the small charts. */
  static curve(m: Pick<FieldMarket, 'buckets'>, w: number, h: number, pad?: number): { edge: string; area: string; bw: number; base: number; L: number[]; R: number[] };
  setMarket(m: FieldMarket, range?: RangeIdx): void;
  updateMarket(m: FieldMarket): void;
  setRange(range: RangeIdx): void;
  getRange(): RangeIdx;
  onChange(fn: (range: RangeIdx, why: ChangeReason) => void): void;
  onCommit(fn: (range: RangeIdx) => void): void;
  /** 0 is full light, 1 is lamps down. */
  setDim(dim: number): void;
  setLanded(bracket: number | null, o?: { instant?: boolean }): void;
  playIntro(): void;
  resize(): void;
  multiple(): number;
  destroy(): void;
}
