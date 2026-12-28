#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ic_test.py — независимая проверка предсказательной силы скора SetupPulse.

Идея: оцениваем скор по КАЖДОЙ закрытой свече (без порога входа и вето),
а не по нескольким десяткам сделок. Так набирается тысячи наблюдений.

ВХОД: один или несколько CSV. Одна строка = одна ЗАКРЫТАЯ свеча.
  Обязательные колонки:
    time          время закрытия свечи (ISO-строка или unix в сек/мс)
    symbol        например BTCUSDT
    tf            например M15 / H1 / H4
    close         цена закрытия
    atr           ATR(14) в ценовых единицах на момент этой свечи
    score_total   знаковый скор: > 0 = перекос в ЛОНГ, < 0 = в ШОРТ
  Необязательные:
    open          если есть, вход считается по open СЛЕДУЮЩЕЙ свечи
    score_*       любые другие колонки со скорами слоёв (score_trend, score_flow …)
  Важно: значения скора на свече t считаются ТОЛЬКО по данным до закрытия t.
  Пустые значения (NaN) допустимы — такие строки пропускаются
  (например, слой «Деривативы» там, где нет истории OI).

ЗАПУСК:
    pip install numpy pandas
    python ic_test.py scores.csv --horizons 4 16 48
    python ic_test.py --demo                # самопроверка на синтетике
    python ic_test.py --demo --demo-signal 1  # синтетика с зашитым сигналом

МЕТОДЫ:
  * Целевая переменная: (close[t+H] - entry) / ATR[t], где entry = open[t+1] (или close[t]).
  * IC = ранговая корреляция Спирмена скора и целевой переменной.
  * p-value: перестановки циклическим сдвигом скора относительно доходностей.
    Это сохраняет автокорреляцию обоих рядов и учитывает перекрытие окон.
  * Агрегация по монетам внутри одного ТФ: IC, взвешенный числом наблюдений.
  * Поправка на множественные проверки: Benjamini–Hochberg отдельно по семействам
    (основная гипотеза / слои / по монетам).
  * Устойчивость: IC на первой и второй половине истории.
  * Децили: средняя доходность в ATR по децилям скора, разница верх–низ и её p-value.
  * Издержки: переводятся в единицы ATR и вычитаются из оценки на сделку.
"""
import argparse
import sys
import numpy as np
import pandas as pd


# ----------------------------------------------------------------------------
# Утилиты
# ----------------------------------------------------------------------------
def zrank(x):
    r = np.array(pd.Series(x).rank(method="average"), dtype=float)
    r = r - r.mean()
    sd = np.sqrt((r * r).mean())
    return r / sd if sd > 0 else np.zeros_like(r)


def bh(p):
    p = np.asarray(p, float)
    n = len(p)
    if n == 0:
        return p
    order = np.argsort(p)
    ranked = p[order] * n / np.arange(1, n + 1)
    q = np.minimum.accumulate(ranked[::-1])[::-1]
    out = np.empty(n)
    out[order] = np.clip(q, 0, 1)
    return out


def decile_labels(s):
    rk = np.array(pd.Series(s).rank(method="average"), dtype=float)
    pct = (rk - 0.5) / len(s)
    return np.minimum((pct * 10).astype(int), 9)


def load(paths):
    df = pd.concat([pd.read_csv(p) for p in paths], ignore_index=True)
    need = {"time", "symbol", "tf", "close", "atr"}
    miss = need - set(df.columns)
    if miss:
        sys.exit(f"В CSV нет обязательных колонок: {sorted(miss)}")
    t = df["time"]
    if pd.api.types.is_numeric_dtype(t):
        df["time"] = pd.to_datetime(t, unit="ms" if t.abs().max() > 1e11 else "s", utc=True)
    else:
        df["time"] = pd.to_datetime(t, utc=True)
    df = df.drop_duplicates(["symbol", "tf", "time"])
    return df.sort_values(["symbol", "tf", "time"]).reset_index(drop=True)


def build_group(g, col, H):
    """Возвращает (скор, будущая доходность в ATR, ATR/цена) без NaN."""
    close = g["close"].to_numpy(float)
    atr = g["atr"].to_numpy(float)
    n = len(g)
    if "open" in g.columns:
        entry = np.full(n, np.nan)
        entry[:-1] = g["open"].to_numpy(float)[1:]
    else:
        entry = close.copy()
    ex = np.full(n, np.nan)
    if n > H:
        ex[:-H] = close[H:]
    with np.errstate(divide="ignore", invalid="ignore"):
        r = (ex - entry) / atr
        vol = atr / close
    s = g[col].to_numpy(float)
    m = np.isfinite(r) & np.isfinite(s) & np.isfinite(vol) & (atr > 0)
    return s[m], r[m], vol[m]


# ----------------------------------------------------------------------------
# Основной тест для набора групп (монет) одного ТФ
# ----------------------------------------------------------------------------
def test_groups(groups, H, n_perm, rng, cost_atr=0.0, want_deciles=False):
    gs = []
    for name, s, r in groups:
        n = len(s)
        if n < max(300, 6 * H):
            continue
        zs, zr = zrank(s), zrank(r)
        h = n // 2
        lo = min(max(2 * H, 100), n // 4)
        g = dict(
            name=name, n=n, zr=zr, ext=np.concatenate([zs, zs]), r=r,
            ic=float(np.mean(zs * zr)),
            ic1=float(np.mean(zrank(s[:h]) * zrank(r[:h]))),
            ic2=float(np.mean(zrank(s[h:]) * zrank(r[h:]))),
            lo=lo, hi=n - lo,
        )
        if want_deciles:
            lab = decile_labels(s)
            g["lab_ext"] = np.concatenate([lab, lab])
            g["lab"] = lab
        gs.append(g)
    if not gs:
        return None

    N = sum(g["n"] for g in gs)
    w = np.array([g["n"] for g in gs], float) / N
    out = dict(n=N, k=len(gs))
    out["ic"] = float(sum(wi * g["ic"] for wi, g in zip(w, gs)))
    out["ic1"] = float(sum(wi * g["ic1"] for wi, g in zip(w, gs)))
    out["ic2"] = float(sum(wi * g["ic2"] for wi, g in zip(w, gs)))

    perm = np.zeros((n_perm, len(gs)))
    shifts = []
    for j, g in enumerate(gs):
        ks = rng.integers(g["lo"], g["hi"] + 1, size=n_perm)
        shifts.append(ks)
        n = g["n"]
        perm[:, j] = [float(np.dot(g["ext"][k:k + n], g["zr"])) / n for k in ks]
    pooled_perm = perm @ w
    out["p"] = (1 + np.sum(np.abs(pooled_perm) >= abs(out["ic"]))) / (n_perm + 1)
    out["groups"] = []
    for j, g in enumerate(gs):
        pj = (1 + np.sum(np.abs(perm[:, j]) >= abs(g["ic"]))) / (n_perm + 1)
        out["groups"].append(dict(name=g["name"], n=g["n"], ic=g["ic"],
                                  ic1=g["ic1"], ic2=g["ic2"], p=pj))

    if want_deciles:
        rows = []
        for d in range(10):
            rr = np.concatenate([g["r"][g["lab"] == d] for g in gs])
            rows.append(dict(decile=d + 1, n=len(rr),
                             mean_atr=float(rr.mean()) if len(rr) else np.nan,
                             pos_rate=float((rr > 0).mean()) if len(rr) else np.nan))
        out["deciles"] = pd.DataFrame(rows)
        top = np.concatenate([g["r"][g["lab"] == 9] for g in gs])
        bot = np.concatenate([g["r"][g["lab"] == 0] for g in gs])
        spread = float(top.mean() - bot.mean())
        sp_perm = np.zeros(n_perm)
        for i in range(n_perm):
            st = sb = 0.0
            ct = cb = 0
            for j, g in enumerate(gs):
                n = g["n"]
                lab = g["lab_ext"][shifts[j][i]:shifts[j][i] + n]
                rt = g["r"][lab == 9]
                rb = g["r"][lab == 0]
                st += rt.sum(); ct += len(rt)
                sb += rb.sum(); cb += len(rb)
            sp_perm[i] = (st / ct - sb / cb) if ct and cb else 0.0
        out["spread"] = spread
        out["spread_p"] = (1 + np.sum(np.abs(sp_perm) >= abs(spread))) / (n_perm + 1)
        out["net_per_trade_atr"] = spread / 2.0 - cost_atr
    return out


# ----------------------------------------------------------------------------
# Демо-данные (для самопроверки скрипта)
# ----------------------------------------------------------------------------
def make_demo(path, planted=0.0, seed=0, n=20000):
    rng = np.random.default_rng(seed)
    rows = []
    t0 = pd.Timestamp("2025-11-19", tz="UTC")
    times = t0 + pd.to_timedelta(np.arange(n) * 15, unit="m")
    for sym in ("BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT"):
        sig = np.zeros(n)
        for i in range(1, n):
            sig[i] = 0.97 * sig[i - 1] + rng.normal(0, 0.2)   # медленный автокоррелированный скор
        sig = np.clip(sig / (sig.std() * 3), -1, 1)
        ret = rng.normal(0, 0.002, n)
        ret[1:] += planted * 0.0006 * sig[:-1]                 # зашитый эффект: скор t влияет на t+1
        close = 100 * np.exp(np.cumsum(ret))
        open_ = np.concatenate([[close[0]], close[:-1]])
        atr = close * 0.0025
        rows.append(pd.DataFrame(dict(
            time=times, symbol=sym, tf="M15", open=open_, close=close, atr=atr,
            score_total=sig,
            score_trend=sig + rng.normal(0, 0.3, n),
            score_flow=rng.normal(0, 0.3, n),                  # чистый шум
        )))
    pd.concat(rows).to_csv(path, index=False)


# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv", nargs="*")
    ap.add_argument("--horizons", type=int, nargs="+", default=[4, 16, 48])
    ap.add_argument("--perms", type=int, default=1000)
    ap.add_argument("--primary", default="score_total", help="основная колонка скора")
    ap.add_argument("--cost-pct", type=float, default=0.12,
                    help="издержки на круг (вход+выход), %% от цены; по умолчанию 0.12 = 2×(0.04+0.02)")
    ap.add_argument("--thr", type=float, nargs="+", default=[0.2, 0.4, 0.6, 0.7],
                    help="пороги |скор| в долях шкалы для гистограммы")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default="ic_results.csv")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--demo-signal", type=float, default=0.0)
    ap.add_argument("--demo-seed", type=int, default=0)
    a = ap.parse_args()

    if a.demo:
        make_demo("demo_scores.csv", planted=a.demo_signal, seed=a.demo_seed)
        a.csv = ["demo_scores.csv"]
        print(f"[demo] синтетика, зашитый сигнал = {a.demo_signal}\n")
    if not a.csv:
        sys.exit("Укажи CSV или --demo")

    df = load(a.csv)
    if a.primary not in df.columns:
        sys.exit(f"Нет колонки {a.primary}")
    score_cols = [c for c in df.columns if c.startswith("score_")]
    layer_cols = [c for c in score_cols if c != a.primary]
    rng = np.random.default_rng(a.seed)

    print("=" * 78)
    print("ПОКРЫТИЕ")
    cov = df.groupby(["tf", "symbol"]).agg(свечей=("time", "size"), с=("time", "min"), по=("time", "max"))
    print(cov.to_string())
    for (tf, sym), g in df.groupby(["tf", "symbol"]):
        dt = g["time"].diff().dropna()
        if len(dt) and (dt > dt.median() * 1.5).any():
            print(f"  ! {sym} {tf}: есть пропуски во времени ({int((dt > dt.median() * 1.5).sum())}) — "
                  f"горизонты считаются по номерам строк, проверь выгрузку")

    rows_primary, rows_layers, rows_sym = [], [], []
    decile_store = {}
    for tf, sub in df.groupby("tf"):
        sec_per_bar = sub.groupby("symbol")["time"].apply(lambda s: s.diff().dt.total_seconds().median()).median()
        cpy = 365.25 * 86400 / sec_per_bar
        for H in a.horizons:
            for col in [a.primary] + layer_cols:
                groups = []
                vols = []
                for sym, g in sub.groupby("symbol"):
                    s, r, v = build_group(g, col, H)
                    groups.append((sym, s, r))
                    vols.append(v)
                is_primary = col == a.primary
                vol = np.concatenate([v for v in vols if len(v)]) if any(len(v) for v in vols) else np.array([0.002])
                cost_atr = (a.cost_pct / 100.0) / float(np.median(vol))
                res = test_groups(groups, H, a.perms, rng, cost_atr=cost_atr, want_deciles=is_primary)
                if res is None:
                    continue
                base = dict(tf=tf, H=H, score=col, n=res["n"], монет=res["k"],
                            IC=res["ic"], IC_1я_половина=res["ic1"], IC_2я_половина=res["ic2"], p=res["p"])
                if is_primary:
                    base.update(spread_ATR=res["spread"], spread_p=res["spread_p"],
                                издержки_ATR=cost_atr, net_на_сделку_ATR=res["net_per_trade_atr"])
                    rows_primary.append(base)
                    decile_store[(tf, H)] = res["deciles"]
                    for gg in res["groups"]:
                        rows_sym.append(dict(tf=tf, H=H, symbol=gg["name"], n=gg["n"], IC=gg["ic"],
                                             IC_1=gg["ic1"], IC_2=gg["ic2"], p=gg["p"]))
                else:
                    rows_layers.append(base)

    def with_q(rows):
        d = pd.DataFrame(rows)
        if len(d):
            d["q_BH"] = bh(d["p"].to_numpy())
        return d

    P, L, S = with_q(rows_primary), with_q(rows_layers), with_q(rows_sym)
    fmt = lambda x: f"{x:.4f}" if isinstance(x, float) else x

    print("\n" + "=" * 78)
    print(f"1. ОСНОВНАЯ ГИПОТЕЗА: {a.primary} → будущая доходность (в ATR). Пул по монетам.")
    print("   IC>0 = скор в нужную сторону. q_BH — p-value с поправкой на множественные проверки.")
    if len(P):
        print(P.to_string(index=False, float_format=lambda x: f"{x:.4f}"))

    print("\n" + "=" * 78)
    print("2. ДЕЦИЛИ основного скора (1 = самый «шортовый», 10 = самый «лонговый»)")
    for (tf, H), d in decile_store.items():
        print(f"\n  ТФ {tf}, горизонт {H} баров:")
        print(d.to_string(index=False, float_format=lambda x: f"{x:.4f}"))

    if len(L):
        print("\n" + "=" * 78)
        print("3. СЛОИ (исследовательская проверка; смотри q_BH, а не p)")
        print(L.to_string(index=False, float_format=lambda x: f"{x:.4f}"))

    if len(S):
        print("\n" + "=" * 78)
        print("4. ПО МОНЕТАМ (основной скор)")
        print(S.to_string(index=False, float_format=lambda x: f"{x:.4f}"))

    print("\n" + "=" * 78)
    print("5. ДОСТИЖИМОСТЬ ПОРОГОВ: как часто |скор| превышает порог")
    for tf, sub in df.groupby("tf"):
        sc = sub[a.primary].to_numpy(float)
        sc = sc[np.isfinite(sc)]
        scale = 100.0 if np.nanmax(np.abs(sc)) > 1.5 else 1.0
        sec_per_bar = sub.groupby("symbol")["time"].apply(lambda s: s.diff().dt.total_seconds().median()).median()
        cpy = 365.25 * 86400 / sec_per_bar
        print(f"\n  ТФ {tf} (шкала ±{scale:g}):")
        hist = []
        for t in a.thr:
            share = float((np.abs(sc) >= t * scale).mean())
            hist.append(dict(порог=t * scale, доля_свечей=share, в_год_на_монету=share * cpy))
        print(pd.DataFrame(hist).to_string(index=False, float_format=lambda x: f"{x:.4f}"))
        pc = np.percentile(np.abs(sc), [50, 75, 90, 95, 99])
        print("  перцентили |скор| 50/75/90/95/99: " + " / ".join(f"{x:.3f}" for x in pc))

    print("\n" + "=" * 78)
    print("ВЕРДИКТ (грубый, только по основной гипотезе)")
    if len(P):
        sig = P[(P["q_BH"] < 0.05) & (P["IC"] > 0)]
        stable = sig[(sig["IC_1я_половина"] > 0) & (sig["IC_2я_половина"] > 0)]
        paying = stable[stable["net_на_сделку_ATR"] > 0]
        if len(paying):
            print("  ПРЕДВАРИТЕЛЬНО ПОДТВЕРЖДЕНО: есть связка ТФ/горизонт со значимым IC>0,")
            print("  устойчивым в обеих половинах и положительной оценкой после издержек:")
            print(paying[["tf", "H", "IC", "q_BH", "net_на_сделку_ATR"]].to_string(index=False, float_format=lambda x: f"{x:.4f}"))
            print("  Дальше: отложенная выборка и forward-тест. Одной истории недостаточно.")
        elif len(stable):
            print("  СТАТИСТИЧЕСКИ ЗНАЧИМО, НО НЕ ПОКРЫВАЕТ ИЗДЕРЖКИ: сигнал есть, торговать им при текущих издержках нельзя.")
        elif len(sig):
            print("  ЗНАЧИМО, НО НЕУСТОЙЧИВО: IC меняет знак между половинами истории.")
        else:
            print("  НЕ ПОДТВЕРЖДЕНО: после поправки на множественные проверки значимого IC>0 нет.")
        print("  Помни: это проверка на истории; результат валиден только если скор считался без заглядывания вперёд.")

    allrows = pd.concat([P.assign(family="primary"), L.assign(family="layers")], ignore_index=True) if len(L) else P.assign(family="primary")
    allrows.to_csv(a.out, index=False)
    print(f"\nТаблица сохранена: {a.out}")


if __name__ == "__main__":
    main()
