import { Timeframe } from '@/types/setup';

const TF_SECONDS_MAP: Record<string, number> = {
  M1: 60,
  M3: 180,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H2: 7200,
  H4: 14400,
  H6: 21600,
  H8: 28800,
  H12: 43200,
  D1: 86400,
  W1: 604800,
};

export function timeframeToSeconds(tf: Timeframe | string): number {
  return TF_SECONDS_MAP[tf] ?? 3600;
}

export function getCandleCloseTimeSec(openTimeSec: number, tfSeconds: number): number {
  return openTimeSec + tfSeconds;
}