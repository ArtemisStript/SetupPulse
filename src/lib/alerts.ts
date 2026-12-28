import { SetupEvaluation } from '@/types/setup';
import { formatPrice } from '@/engine/indicators';

export async function requestBrowserAlertPermission(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  const res = await Notification.requestPermission();
  return res === 'granted';
}

export function triggerSetupEntryAlert(evalResult: SetupEvaluation): void {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  ) {
    return;
  }

  if (
    (evalResult.verdict !== 'LONG' && evalResult.verdict !== 'SHORT') ||
    evalResult.probability < 70 ||
    !evalResult.levels ||
    evalResult.levels.rr < 2.0
  ) {
    return;
  }

  const dirRu = evalResult.verdict === 'LONG' ? 'ЛОНГ' : 'ШОРТ';
  const title = `SetupPulse: ${dirRu} по ${evalResult.symbol} PERP (${evalResult.timeframe})`;
  const body = `Вероятность ${evalResult.probability}% · R:R 1:${evalResult.levels.rr.toFixed(
    2
  )} | Вход $${formatPrice(evalResult.levels.entry)} · Стоп $${formatPrice(
    evalResult.levels.stopLoss
  )} · Тейк $${formatPrice(evalResult.levels.takeProfit)}`;

  try {
    new Notification(title, { body });
  } catch {}
}
