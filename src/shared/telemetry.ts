export type LookupPath = 'spatial' | 'cache' | 'vision' | 'local' | 'degraded';

export interface LookupTimingSample {
  ts: number;
  triggerToCropMs: number;
  cropToIpcMs: number;
  ipcToTtftMs: number;
  ipcToNameMs: number;
  totalMs: number;
  portraitMs: number;
  path: LookupPath;
}

export interface TelemetrySummary {
  count: number;
  p50TotalMs: number;
  p95TotalMs: number;
  p50NameMs: number;
  p95NameMs: number;
  todayCalls: number;
  datePst: string;
}

export function getPacificDateString(now = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(now));
    const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

export function computePercentiles(
  samples: LookupTimingSample[],
  todayCalls = 0,
  datePst = getPacificDateString()
): TelemetrySummary {
  if (samples.length === 0) {
    return {
      count: 0,
      p50TotalMs: 0,
      p95TotalMs: 0,
      p50NameMs: 0,
      p95NameMs: 0,
      todayCalls,
      datePst,
    };
  }
  const totals = samples.map((s) => s.totalMs).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const names = samples.map((s) => s.ipcToNameMs).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  return {
    count: samples.length,
    p50TotalMs: percentile(totals, 50),
    p95TotalMs: percentile(totals, 95),
    p50NameMs: percentile(names, 50),
    p95NameMs: percentile(names, 95),
    todayCalls,
    datePst,
  };
}

export class TelemetryRingBuffer {
  private samples: LookupTimingSample[] = [];
  private todayCalls = 0;
  private datePst = getPacificDateString();

  constructor(private readonly maxEntries = 100) {}

  load(state?: { samples?: LookupTimingSample[]; todayCalls?: number; datePst?: string }): void {
    if (!state) return;
    if (Array.isArray(state.samples)) {
      this.samples = state.samples.slice(-this.maxEntries);
    }
    const today = getPacificDateString();
    if (state.datePst === today && typeof state.todayCalls === 'number') {
      this.todayCalls = state.todayCalls;
      this.datePst = today;
    } else {
      this.todayCalls = 0;
      this.datePst = today;
    }
  }

  pushSample(sample: LookupTimingSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.maxEntries) {
      this.samples.splice(0, this.samples.length - this.maxEntries);
    }
  }

  incrementApiCall(now = Date.now()): void {
    const today = getPacificDateString(now);
    if (this.datePst !== today) {
      this.datePst = today;
      this.todayCalls = 0;
    }
    this.todayCalls++;
  }

  getSummary(now = Date.now()): TelemetrySummary {
    const today = getPacificDateString(now);
    const calls = this.datePst === today ? this.todayCalls : 0;
    return computePercentiles(this.samples, calls, today);
  }

  serialize(): { samples: LookupTimingSample[]; todayCalls: number; datePst: string } {
    return {
      samples: this.samples,
      todayCalls: this.todayCalls,
      datePst: this.datePst,
    };
  }
}
