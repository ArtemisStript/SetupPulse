/**
 * УСТАРЕЛО. Этот скрипт проверял упрощённую модель (импульс за 20 баров, RSI в обратную сторону,
 * положение в канале), а не движок приложения, поэтому его вердикты не относились к продукту.
 *
 * Актуальный порядок проверки предсказательной силы:
 *   1) npm run export-scores -- --symbols BTCUSDT,ETHUSDT,SOLUSDT --tfs H1,H4 --months 12 --out scores.csv
 *   2) python scripts/ic_test.py scores.csv --horizons 4 16 48
 * (скоры считаются ТЕМ ЖЕ движком, что даёт вердикты в приложении).
 */
console.error(
  'run-predictive-power.ts устарел и отключён: он проверял не тот скор. ' +
    'Используйте: npm run export-scores, затем python scripts/ic_test.py (см. комментарий в начале файла).'
);
process.exit(1);
