export interface TrendChartPoint {
  readonly id: string;
  /** When it was measured, in milliseconds since the epoch. */
  readonly at: number;
  /** `null` is a gap in the line: nothing was measured. It is not zero. */
  readonly value: number | null;
  /** The lowest and highest measurement behind the value. */
  readonly low?: number;
  readonly high?: number;
  /** Marks a gap as a failure. */
  readonly failed?: boolean;
}

/** A moment from which on values may differ for a reason, such as a new version of a tool. */
export interface TrendChartMarker {
  readonly at: number;
  readonly label: string;
}
