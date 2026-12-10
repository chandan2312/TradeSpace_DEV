import pandas as pd
import numpy as np

CUTOFF = '2025-01-01'

def load_m5_index(sym):
    if sym == 'SP500':
        df = pd.read_csv(
            'R:/TradeSpace/tick-data/SPX500/SPX500_5.csv',
            sep='\t', header=None, names=['timestamp', 'open', 'high', 'low', 'close', 'volume'],
        )
        spread = 0.45
    elif sym == 'NAS100':
        df = pd.read_csv(
            'R:/TradeSpace/tick-data/NAS100/NAS100_5.csv',
            sep='\t', header=None, names=['timestamp', 'open', 'high', 'low', 'close', 'volume'],
        )
        spread = 1.8
    elif sym == 'DJ30':
        df = pd.read_csv(
            'R:/TradeSpace/tick-data/DJ30/DJ30_5.csv',
            sep='\t', header=None, names=['timestamp', 'open', 'high', 'low', 'close', 'volume'],
        )
        spread = 2.5
    else:
        raise ValueError(sym)

    df['ts'] = pd.to_datetime(df['timestamp'], utc=True)
    df = df[df['ts'] < CUTOFF].sort_values('ts').drop_duplicates('ts').reset_index(drop=True)
    assert len(df) > 0 and df['ts'].max() < pd.Timestamp(CUTOFF, tz='UTC'), f'OOS leak guard failed for {sym}'
    return df, spread


def prep_symbol(sym):
    m5, spread = load_m5_index(sym)
    m5['ts_eet'] = m5['ts'].dt.tz_convert('Europe/Athens')
    m5 = m5[m5['ts_eet'].dt.day_of_week < 5].reset_index(drop=True)
    m5['year'] = m5['ts_eet'].dt.year
    m5['hm'] = m5['ts_eet'].dt.hour * 60 + m5['ts_eet'].dt.minute
    m5['dt'] = m5['ts_eet'].dt.date
    m5['t_sec'] = m5['ts'].dt.as_unit('s').astype('int64')

    idx_df = m5.set_index('ts')[['open', 'high', 'low', 'close']]
    m15 = idx_df.resample('15min').agg({'open': 'first', 'high': 'max', 'low': 'min', 'close': 'last'}).dropna().reset_index()
    h1  = idx_df.resample('1h').agg({'open': 'first', 'high': 'max', 'low': 'min', 'close': 'last'}).dropna().reset_index()
    h4  = idx_df.resample('4h').agg({'open': 'first', 'high': 'max', 'low': 'min', 'close': 'last'}).dropna().reset_index()

    for f in (m15, h1, h4):
        f['ts_eet'] = f['ts'].dt.tz_convert('Europe/Athens')
        f = f  # keep ref
    m15 = m15[m15['ts_eet'].dt.day_of_week < 5].reset_index(drop=True)
    h1  = h1[h1['ts_eet'].dt.day_of_week < 5].reset_index(drop=True)
    h4  = h4[h4['ts_eet'].dt.day_of_week < 5].reset_index(drop=True)

    for f in (m15, h1, h4):
        f['dt'] = f['ts_eet'].dt.date
        f['hm'] = f['ts_eet'].dt.hour * 60 + f['ts_eet'].dt.minute
        f['year'] = f['ts_eet'].dt.year
        f['t_sec'] = f['ts'].dt.as_unit('s').astype('int64')

    # Daily context built strictly from previous completed EET trading days
    d_rows = []
    for dt_v, g in m15.groupby('dt', sort=True):
        rth = g[(g['hm'] >= 990) & (g['hm'] < 1380)]
        if len(rth) < 16:
            continue
        lon = g[(g['hm'] >= 540) & (g['hm'] < 960)]
        asia = g[(g['hm'] >= 120) & (g['hm'] < 480)]
        or15 = rth[rth['hm'] == 990]
        or30 = rth[rth['hm'] < 1020]
        d_rows.append({
            'dt': dt_v,
            'd_h': g['high'].max(), 'd_l': g['low'].min(), 'd_c': g['close'].iloc[-1], 'd_o': g['open'].iloc[0],
            'rth_o': rth['open'].iloc[0],
            'lon_h': lon['high'].max() if len(lon) else np.nan, 'lon_l': lon['low'].min() if len(lon) else np.nan,
            'asia_h': asia['high'].max() if len(asia) else np.nan, 'asia_l': asia['low'].min() if len(asia) else np.nan,
            'or15_h': or15['high'].max() if len(or15) else np.nan, 'or15_l': or15['low'].min() if len(or15) else np.nan,
            'or30_h': or30['high'].max() if len(or30) else np.nan, 'or30_l': or30['low'].min() if len(or30) else np.nan,
        })
    ddf = pd.DataFrame(d_rows).sort_values('dt').reset_index(drop=True)
    ddf['pdh'] = ddf['d_h'].shift(1)
    ddf['pdl'] = ddf['d_l'].shift(1)
    ddf['pdc'] = ddf['d_c'].shift(1)
    ddf['pdo'] = ddf['d_o'].shift(1)
    p_rng = (ddf['d_h'] - ddf['d_l']).shift(1)
    ddf['d_atr10'] = np.maximum(
        p_rng,
        np.maximum((ddf['pdh'] - ddf['d_c'].shift(2)).abs(), (ddf['pdl'] - ddf['d_c'].shift(2)).abs())
    ).rolling(10).mean()
    ddf['de20'] = ddf['d_c'].ewm(span=20, adjust=False).mean().shift(1)
    ddf['de50'] = ddf['d_c'].ewm(span=50, adjust=False).mean().shift(1)
    ddf['is_nr4'] = p_rng <= p_rng.rolling(4).min() + 1e-9
    dd = ddf['d_c'].diff()
    ddf['d_rsi2'] = (
        100 - 100 / (1 + dd.clip(lower=0).ewm(alpha=0.5, adjust=False).mean() / np.maximum((-dd).clip(lower=0).ewm(alpha=0.5, adjust=False).mean(), 1e-8))
    ).shift(1)

    # H4 features (shifted strictly by closed bar time cts = ts + 4h)
    h4['h4_e20'] = h4['close'].ewm(span=20, adjust=False).mean()
    h4['h4_e50'] = h4['close'].ewm(span=50, adjust=False).mean()
    h4['h4_hh10'] = h4['high'].shift(1).rolling(10).max()
    h4['h4_ll10'] = h4['low'].shift(1).rolling(10).min()
    h4['cts'] = h4['ts'] + pd.Timedelta(hours=4)

    # H1 features (closed bar time cts = ts + 1h)
    p1c = h1['close'].shift(1).fillna(h1['open'])
    h1['h1_tr'] = np.maximum(h1['high'] - h1['low'], np.maximum((h1['high'] - p1c).abs(), (h1['low'] - p1c).abs()))
    h1['h1_atr'] = h1['h1_tr'].rolling(14).mean()
    h1['h1_e20'] = h1['close'].ewm(span=20, adjust=False).mean()
    h1['h1_e50'] = h1['close'].ewm(span=50, adjust=False).mean()
    h1['h1_hh10'] = h1['high'].shift(1).rolling(10).max()
    h1['h1_ll10'] = h1['low'].shift(1).rolling(10).min()
    h1['bb_mid'] = h1['close'].rolling(20).mean()
    h1['bb_sd'] = h1['close'].rolling(20).std()
    h1['bb_w'] = (4 * h1['bb_sd']) / h1['bb_mid']
    h1['bb_sqz'] = h1['bb_w'].shift(1) < h1['bb_w'].shift(1).rolling(120).quantile(0.25)
    h1['bp'] = np.where((h1['high'] - h1['low']) > 0, (h1['close'] - h1['open']).abs() / (h1['high'] - h1['low']), 0.0)
    h1['cts'] = h1['ts'] + pd.Timedelta(hours=1)

    # M15 features (closed bar time cts = ts + 15m)
    m15['e20'] = m15['close'].ewm(span=20, adjust=False).mean()
    m15['e50'] = m15['close'].ewm(span=50, adjust=False).mean()
    m15['bp'] = np.where((m15['high'] - m15['low']) > 0, (m15['close'] - m15['open']).abs() / (m15['high'] - m15['low']), 0.0)
    m15['cts'] = m15['ts'] + pd.Timedelta(minutes=15)

    h1m = pd.merge_asof(h1.sort_values('cts'), h4[['cts', 'h4_e20', 'h4_e50', 'h4_hh10', 'h4_ll10']], on='cts', direction='backward')
    h1m = h1m.merge(ddf, on='dt', how='inner').dropna().sort_values('ts').reset_index(drop=True)

    m15m = pd.merge_asof(m15.sort_values('cts'), h4[['cts', 'h4_e20', 'h4_e50', 'h4_hh10', 'h4_ll10']], on='cts', direction='backward')
    m15m = pd.merge_asof(m15m.sort_values('cts'), h1[['cts', 'h1_e20', 'h1_e50', 'h1_atr', 'h1_hh10', 'h1_ll10', 'bb_sqz']], on='cts', direction='backward')
    m15m = m15m.merge(ddf, on='dt', how='inner').dropna().sort_values('ts').reset_index(drop=True)

    return m5, m15m, h1m, spread


def eval_m5(sigs, m5_t, m5_o, m5_h, m5_l, m5_c, m5_hm, m5_dt, spread, comm=0.04, max_hold_sec=48*3600, close_eet_min=None, use_partials=True):
    """Strict causal execution on M5 bars (SL checked before TP inside each M5 bar, spread applied)."""
    rows = []
    avail_t = 0
    for (cts, yr_v, d, epx, risk, label) in sigs:
        if cts < avail_t:
            continue
        k0 = np.searchsorted(m5_t, cts, side='left')
        if k0 >= len(m5_t) - 3:
            continue
        fill = (m5_o[k0] + 0.5 * spread) if d == 1 else (m5_o[k0] - 0.5 * spread)
        sl = epx - d * risk
        if use_partials:
            tp1 = epx + d * 1.5 * risk
            tp2 = epx + d * 2.5 * risk
            tp3 = epx + d * 4.0 * risk
        else:
            tp1 = epx + d * 2.0 * risk
        t1 = t2 = be = done = False
        rp = 0.0
        k_end = min(len(m5_t), np.searchsorted(m5_t, cts + max_hold_sec, side='right'))
        sdt = m5_dt[k0]
        kk = k0
        while kk < k_end:
            if close_eet_min is not None and (m5_dt[kk] != sdt or m5_hm[kk] >= close_eet_min):
                rem = 0.3 if t2 else (0.6 if t1 else 1.0)
                ex = (m5_o[kk] - 0.5 * spread) if d == 1 else (m5_o[kk] + 0.5 * spread)
                rp += rem * max(-1.2, min(4.0, d * (ex - fill) / risk))
                avail_t = m5_t[kk]
                done = True
                break
            bh, bl = m5_h[kk] - 0.5 * spread, m5_l[kk] - 0.5 * spread
            ah, al = m5_h[kk] + 0.5 * spread, m5_l[kk] + 0.5 * spread
            csl = fill if be else sl
            # Conservative: check SL hit FIRST on every bar!
            if d == 1:
                if bl <= csl:
                    rem = 0.3 if t2 else (0.6 if t1 else 1.0)
                    rp += rem * ((csl - fill) / risk)
                    avail_t = m5_t[kk] + 300
                    done = True
                    break
                if use_partials:
                    if not t1 and bh >= tp1:
                        rp += 0.4 * ((tp1 - fill) / risk); t1 = be = True
                    if t1 and not t2 and bh >= tp2:
                        rp += 0.3 * ((tp2 - fill) / risk); t2 = True
                    if t1 and t2 and bh >= tp3:
                        rp += 0.3 * ((tp3 - fill) / risk); avail_t = m5_t[kk] + 300; done = True; break
                else:
                    if bh >= tp1:
                        rp += ((tp1 - fill) / risk); avail_t = m5_t[kk] + 300; done = True; break
            else:
                if ah >= csl:
                    rem = 0.3 if t2 else (0.6 if t1 else 1.0)
                    rp += rem * ((fill - csl) / risk)
                    avail_t = m5_t[kk] + 300
                    done = True
                    break
                if use_partials:
                    if not t1 and al <= tp1:
                        rp += 0.4 * ((fill - tp1) / risk); t1 = be = True
                    if t1 and not t2 and al <= tp2:
                        rp += 0.3 * ((fill - tp2) / risk); t2 = True
                    if t1 and t2 and al <= tp3:
                        rp += 0.3 * ((fill - tp3) / risk); avail_t = m5_t[kk] + 300; done = True; break
                else:
                    if al <= tp1:
                        rp += ((fill - tp1) / risk); avail_t = m5_t[kk] + 300; done = True; break
            kk += 1
        if not done:
            kl = k_end - 1
            ex = (m5_c[kl] - 0.5 * spread) if d == 1 else (m5_c[kl] + 0.5 * spread)
            rem = 0.3 if t2 else (0.6 if t1 else 1.0)
            rp += rem * (d * (ex - fill) / risk)
            avail_t = m5_t[kl] + 300
        rows.append({'y': int(yr_v), 'd': int(d), 'r': rp - comm})
    return pd.DataFrame(rows)


def print_stats(name, df):
    if len(df) < 25:
        return
    df = df.copy()
    df['era'] = np.where(df['y'] <= 2020, 'E1(17-20)', np.where(df['y'] <= 2022, 'E2(21-22)', 'E3(23-24)'))
    gw = df[df['r'] > 0]['r'].sum()
    gl = -df[df['r'] < 0]['r'].sum()
    pf = gw / gl if gl > 0 else 99.0
    cum = df['r'].cumsum()
    dd = (cum.cummax() - cum).max()
    wr = (df['r'] > 0.15).mean() * 100
    b = df[df['d'] == 1]
    s = df[df['d'] == -1]
    b_net = b['r'].sum() if len(b) else 0.0
    s_net = s['r'].sum() if len(s) else 0.0
    b_pf = (b[b['r'] > 0]['r'].sum() / max(1e-9, -b[b['r'] < 0]['r'].sum())) if len(b) else 0.0
    s_pf = (s[s['r'] > 0]['r'].sum() / max(1e-9, -s[s['r'] < 0]['r'].sum())) if len(s) else 0.0
    eras = ' '.join(f"{e[:2]}:{df[df['era'] == e]['r'].sum():+5.1f}" for e in ('E1(17-20)', 'E2(21-22)', 'E3(23-24)') if len(df[df['era'] == e]))
    yrs_pos = sum(1 for _, g in df.groupby('y') if g['r'].sum() > 0)
    yrs_tot = df['y'].nunique()
    print(f"  {name:30s} | N={len(df):4d} WR={wr:4.1f}% Net={df['r'].sum():+6.1f}R PF={pf:4.2f} DD={dd:4.1f}R ({yrs_pos}/{yrs_tot}y) | B:{b_net:+5.1f}({b_pf:.2f}) S:{s_net:+5.1f}({s_pf:.2f}) | {eras}")


for sym in ['SP500', 'NAS100', 'DJ30']:
    m5, m15, h1, spread = prep_symbol(sym)
    m5_t = m5['t_sec'].values; m5_o = m5['open'].values; m5_h = m5['high'].values
    m5_l = m5['low'].values; m5_c = m5['close'].values; m5_hm = m5['hm'].values; m5_dt = m5['dt'].values

    # ---------- H1 SIGNALS ----------
    hc = h1['close'].values; hh = h1['high'].values; hl = h1['low'].values; ho = h1['open'].values
    h_ts = h1['t_sec'].values + 3600; h_yr = h1['year'].values; h_hm = h1['hm'].values
    h_da = h1['d_atr10'].values; h_pdc = h1['pdc'].values; h_de20 = h1['de20'].values; h_de50 = h1['de50'].values
    h_e20 = h1['h1_e20'].values; h_e50 = h1['h1_e50'].values; h_atr = h1['h1_atr'].values; h_bp = h1['bp'].values
    h4_e20 = h1['h4_e20'].values; h4_e50 = h1['h4_e50'].values
    h4_hh10 = h1['h4_hh10'].values; h4_ll10 = h1['h4_ll10'].values
    h1_hh10 = h1['h1_hh10'].values; h1_ll10 = h1['h1_ll10'].values; h_sqz = h1['bb_sqz'].values
    h_rsi2 = h1['d_rsi2'].values

    H1S = {
        'H1_3BAR_PB_BIDIR_055': [],
        'H1_3BAR_PB_BIDIR_D1H4': [],
        'H4_DON10_BO_BIDIR_065': [],
        'H4_DON10_BO_BIDIR_ANY': [],
        'H1_SQZ_BO_BIDIR_055': [],
        'H1_DON10_BO_BIDIR_055': [],
        'H1_PB_RTH_ONLY_BIDIR': [],
    }
    for i in range(60, len(h1)):
        ci, oi, hi, li = hc[i], ho[i], hh[i], hl[i]
        da = h_da[i]
        if not (da > 0): continue
        d1u = h_pdc[i] > h_de20[i] and h_de20[i] > h_de50[i]
        d1d = h_pdc[i] < h_de20[i] and h_de20[i] < h_de50[i]
        h4u = ci > h4_e20[i] and h4_e20[i] > h4_e50[i]
        h4d = ci < h4_e20[i] and h4_e20[i] < h4_e50[i]
        h1u = ci > h_e20[i] and h_e20[i] > h_e50[i]
        h1d = ci < h_e20[i] and h_e20[i] < h_e50[i]
        disp_b = ci > oi and h_bp[i] >= 0.45 and (ci - oi) >= 0.55 * h_atr[i]
        disp_s = ci < oi and h_bp[i] >= 0.45 and (oi - ci) >= 0.55 * h_atr[i]

        pb_b = hc[i-1] < ho[i-1] and hc[i-2] < ho[i-2] and ci > hh[i-1] and ci > oi and h_bp[i] >= 0.45
        pb_s = hc[i-1] > ho[i-1] and hc[i-2] > ho[i-2] and ci < hl[i-1] and ci < oi and h_bp[i] >= 0.45

        if pb_b or pb_s:
            d = 1 if pb_b else -1
            if (d == 1 and d1u and h4u) or (d == -1 and d1d and h4d):
                raw = ci - min(li, hl[i-1], hl[i-2]) if d == 1 else max(hi, hh[i-1], hh[i-2]) - ci
                r = min(1.0 * da, max(0.55 * da, raw, spread * 8))
                H1S['H1_3BAR_PB_BIDIR_D1H4'].append((h_ts[i], h_yr[i], d, ci, r, 'pb_d1h4'))
            if (d == 1 and d1u and h1u) or (d == -1 and d1d and h1d):
                raw = ci - min(li, hl[i-1], hl[i-2]) if d == 1 else max(hi, hh[i-1], hh[i-2]) - ci
                r = min(1.0 * da, max(0.55 * da, raw, spread * 8))
                H1S['H1_3BAR_PB_BIDIR_055'].append((h_ts[i], h_yr[i], d, ci, r, 'pb_055'))
                if 900 <= h_hm[i] <= 1260:
                    H1S['H1_PB_RTH_ONLY_BIDIR'].append((h_ts[i], h_yr[i], d, ci, r, 'pb_rth'))

        if d1u and ci > h4_hh10[i] and hc[i-1] <= h4_hh10[i] and disp_b:
            r = max(0.65 * da, spread * 8)
            H1S['H4_DON10_BO_BIDIR_065'].append((h_ts[i], h_yr[i], 1, ci, r, 'h4don'))
        elif d1d and ci < h4_ll10[i] and hc[i-1] >= h4_ll10[i] and disp_s:
            r = max(0.65 * da, spread * 8)
            H1S['H4_DON10_BO_BIDIR_065'].append((h_ts[i], h_yr[i], -1, ci, r, 'h4don'))

        if ci > h4_hh10[i] and hc[i-1] <= h4_hh10[i] and disp_b:
            H1S['H4_DON10_BO_BIDIR_ANY'].append((h_ts[i], h_yr[i], 1, ci, max(0.65 * da, spread * 8), 'h4don_any'))
        elif ci < h4_ll10[i] and hc[i-1] >= h4_ll10[i] and disp_s:
            H1S['H4_DON10_BO_BIDIR_ANY'].append((h_ts[i], h_yr[i], -1, ci, max(0.65 * da, spread * 8), 'h4don_any'))

        if h_sqz[i]:
            if d1u and ci > h1_hh10[i] and disp_b:
                H1S['H1_SQZ_BO_BIDIR_055'].append((h_ts[i], h_yr[i], 1, ci, max(0.55 * da, spread * 8), 'sqz'))
            elif d1d and ci < h1_ll10[i] and disp_s:
                H1S['H1_SQZ_BO_BIDIR_055'].append((h_ts[i], h_yr[i], -1, ci, max(0.55 * da, spread * 8), 'sqz'))

        if d1u and ci > h1_hh10[i] and hc[i-1] <= h1_hh10[i] and disp_b:
            H1S['H1_DON10_BO_BIDIR_055'].append((h_ts[i], h_yr[i], 1, ci, max(0.55 * da, spread * 8), 'h1don'))
        elif d1d and ci < h1_ll10[i] and hc[i-1] >= h1_ll10[i] and disp_s:
            H1S['H1_DON10_BO_BIDIR_055'].append((h_ts[i], h_yr[i], -1, ci, max(0.55 * da, spread * 8), 'h1don'))

    # ---------- M15 SIGNALS ----------
    mc = m15['close'].values; mh = m15['high'].values; ml = m15['low'].values; mo = m15['open'].values
    m_ts = m15['t_sec'].values + 900; m_yr = m15['year'].values; m_hm = m15['hm'].values; m_dt = m15['dt'].values
    m_da = m15['d_atr10'].values; m_pdc = m15['pdc'].values; m_pdh = m15['pdh'].values; m_pdl = m15['pdl'].values
    m_de20 = m15['de20'].values; m_de50 = m15['de50'].values; m_ro = m15['rth_o'].values
    m_o15h = m15['or15_h'].values; m_o15l = m15['or15_l'].values; m_o30h = m15['or30_h'].values; m_o30l = m15['or30_l'].values
    m_lonh = m15['lon_h'].values; m_lonl = m15['lon_l'].values
    m_e20 = m15['e20'].values; m_e50 = m15['e50'].values; m_h1e20 = m15['h1_e20'].values; m_h1e50 = m15['h1_e50'].values
    m_h4e20 = m15['h4_e20'].values; m_h4e50 = m15['h4_e50'].values
    m_bp = m15['bp'].values; m_rsi2 = m15['d_rsi2'].values; m_nr4 = m15['is_nr4'].values

    M15S = {
        'M15_1800_3BAR_PB_BIDIR_035': [],
        'M15_1800_3BAR_PB_BIDIR_045': [],
        'M15_1500_2100_3BAR_PB_BIDIR': [],
        'M15_RTH_GAP_FAIL_BIDIR': [],
        'M15_RTH_OR30_TRAP_BIDIR': [],
        'M15_LON_PD_SWEEP_BIDIR': [],
        'M15_NY_PD_SWEEP_BIDIR': [],
        'M15_NY_PD_SWEEP_TREND': [],
        'M15_D1_NR4_BO_BIDIR': [],
        'M15_D1_RSI2_BIDIR': [],
        'M15_PDHL_2BAR_ACCEPT_BIDIR': [],
        'M15_PWR_HOUR_BIDIR_045': [],
        'M15_OR30_CONT_BIDIR_040': [],
        'M15_LON_CONT_D1_BIDIR': [],
    }
    dd_map = {}
    last_pb18 = -999
    last_pb_all = -999

    for i in range(60, len(m15)):
        ci, oi, hi, li = mc[i], mo[i], mh[i], ml[i]
        da = m_da[i]; hm = m_hm[i]; dti = m_dt[i]
        if not (da > 0): continue
        if dti not in dd_map: dd_map[dti] = set()
        d1u = m_pdc[i] > m_de20[i] and m_de20[i] > m_de50[i]
        d1d = m_pdc[i] < m_de20[i] and m_de20[i] < m_de50[i]
        h4u = ci > m_h4e20[i] and m_h4e20[i] > m_h4e50[i]
        h4d = ci < m_h4e20[i] and m_h4e20[i] < m_h4e50[i]
        h1u = ci > m_h1e20[i] and m_h1e20[i] > m_h1e50[i]
        h1d = ci < m_h1e20[i] and m_h1e20[i] < m_h1e50[i]
        m15u = m_e20[i] > m_e50[i]; m15d = m_e20[i] < m_e50[i]

        pb_b = mc[i-1] < mo[i-1] and mc[i-2] < mo[i-2] and ci > mh[i-1] and ci > oi and m_bp[i] >= 0.50
        pb_s = mc[i-1] > mo[i-1] and mc[i-2] > mo[i-2] and ci < ml[i-1] and ci < oi and m_bp[i] >= 0.50

        if 1080 <= hm <= 1290 and i - last_pb18 >= 8:
            if (d1u and h1u and pb_b) or (d1d and h1d and pb_s):
                d = 1 if pb_b else -1
                raw = ci - min(li, ml[i-1], ml[i-2]) if d == 1 else max(hi, mh[i-1], mh[i-2]) - ci
                M15S['M15_1800_3BAR_PB_BIDIR_035'].append((m_ts[i], m_yr[i], d, ci, min(0.75 * da, max(0.35 * da, raw, spread * 8)), 'pb18_35'))
                M15S['M15_1800_3BAR_PB_BIDIR_045'].append((m_ts[i], m_yr[i], d, ci, min(0.85 * da, max(0.45 * da, raw, spread * 8)), 'pb18_45'))
                last_pb18 = i

        if 900 <= hm <= 1290 and i - last_pb_all >= 8:
            if (d1u and h4u and h1u and pb_b) or (d1d and h4d and h1d and pb_s):
                d = 1 if pb_b else -1
                raw = ci - min(li, ml[i-1], ml[i-2]) if d == 1 else max(hi, mh[i-1], mh[i-2]) - ci
                M15S['M15_1500_2100_3BAR_PB_BIDIR'].append((m_ts[i], m_yr[i], d, ci, min(0.85 * da, max(0.45 * da, raw, spread * 8)), 'pball'))
                last_pb_all = i

        if 'GAP' not in dd_map[dti] and 990 <= hm <= 1050:
            gap = (m_ro[i] - m_pdc[i]) / da
            if gap > 0.30 and ci < m_o15l[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_RTH_GAP_FAIL_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, max(0.45 * da, spread * 8), 'gap'))
                dd_map[dti].add('GAP')
            elif gap < -0.30 and ci > m_o15h[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_RTH_GAP_FAIL_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, max(0.45 * da, spread * 8), 'gap'))
                dd_map[dti].add('GAP')

        if 'OR30_TRAP' not in dd_map[dti] and 1020 <= hm <= 1140:
            wh = np.max(mh[i-4:i+1]); wl = np.min(ml[i-4:i+1])
            if wh > m_o30h[i] and ci < m_o30h[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_RTH_OR30_TRAP_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, min(0.75 * da, max(0.40 * da, wh - ci, spread * 8)), 'or_trap'))
                dd_map[dti].add('OR30_TRAP')
            elif wl < m_o30l[i] and ci > m_o30l[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_RTH_OR30_TRAP_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, min(0.75 * da, max(0.40 * da, ci - wl, spread * 8)), 'or_trap'))
                dd_map[dti].add('OR30_TRAP')

        if 'LON_PD' not in dd_map[dti] and 540 <= hm <= 840:
            wh = np.max(mh[i-4:i+1]); wl = np.min(ml[i-4:i+1])
            if wh > m_pdh[i] and ci < m_pdh[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_LON_PD_SWEEP_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, min(0.75 * da, max(0.40 * da, wh - ci, spread * 8)), 'lon_pd'))
                dd_map[dti].add('LON_PD')
            elif wl < m_pdl[i] and ci > m_pdl[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_LON_PD_SWEEP_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, min(0.75 * da, max(0.40 * da, ci - wl, spread * 8)), 'lon_pd'))
                dd_map[dti].add('LON_PD')

        if 'NY_PD' not in dd_map[dti] and 960 <= hm <= 1140:
            wh = np.max(mh[i-4:i+1]); wl = np.min(ml[i-4:i+1])
            if wh > m_pdh[i] and ci < m_pdh[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_NY_PD_SWEEP_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, min(0.80 * da, max(0.45 * da, wh - ci, spread * 8)), 'ny_pd'))
                if d1d: M15S['M15_NY_PD_SWEEP_TREND'].append((m_ts[i], m_yr[i], -1, ci, min(0.80 * da, max(0.45 * da, wh - ci, spread * 8)), 'ny_pdt'))
                dd_map[dti].add('NY_PD')
            elif wl < m_pdl[i] and ci > m_pdl[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_NY_PD_SWEEP_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, min(0.80 * da, max(0.45 * da, ci - wl, spread * 8)), 'ny_pd'))
                if d1u: M15S['M15_NY_PD_SWEEP_TREND'].append((m_ts[i], m_yr[i], 1, ci, min(0.80 * da, max(0.45 * da, ci - wl, spread * 8)), 'ny_pdt'))
                dd_map[dti].add('NY_PD')

        if 'NR4' not in dd_map[dti] and m_nr4[i] and 990 <= hm <= 1200:
            if d1u and ci > m_pdh[i] and mc[i-1] <= m_pdh[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_D1_NR4_BO_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, max(0.50 * da, spread * 8), 'nr4'))
                dd_map[dti].add('NR4')
            elif d1d and ci < m_pdl[i] and mc[i-1] >= m_pdl[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_D1_NR4_BO_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, max(0.50 * da, spread * 8), 'nr4'))
                dd_map[dti].add('NR4')

        if hm == 990:
            if m_rsi2[i] < 15 and m_pdc[i] > m_de50[i]:
                M15S['M15_D1_RSI2_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, max(0.45 * da, spread * 8), 'rsi2'))
            elif m_rsi2[i] > 85 and m_pdc[i] < m_de50[i]:
                M15S['M15_D1_RSI2_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, max(0.45 * da, spread * 8), 'rsi2'))

        if 'PD2' not in dd_map[dti] and 975 <= hm <= 1215:
            if d1u and ci > m_pdh[i] and mc[i-1] > m_pdh[i] and ci > oi and m_bp[i] >= 0.50:
                M15S['M15_PDHL_2BAR_ACCEPT_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, max(0.45 * da, spread * 8), 'pd2'))
                dd_map[dti].add('PD2')
            elif d1d and ci < m_pdl[i] and mc[i-1] < m_pdl[i] and ci < oi and m_bp[i] >= 0.50:
                M15S['M15_PDHL_2BAR_ACCEPT_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, max(0.45 * da, spread * 8), 'pd2'))
                dd_map[dti].add('PD2')

        if hm == 1275:
            if d1u and ci > m_ro[i] and m15u:
                M15S['M15_PWR_HOUR_BIDIR_045'].append((m_ts[i], m_yr[i], 1, ci, max(0.45 * da, spread * 8), 'pwr'))
            elif d1d and ci < m_ro[i] and m15d:
                M15S['M15_PWR_HOUR_BIDIR_045'].append((m_ts[i], m_yr[i], -1, ci, max(0.45 * da, spread * 8), 'pwr'))

        if hm == 1065:
            if d1u and ci > m_o30h[i] and ci > m_e20[i]:
                M15S['M15_OR30_CONT_BIDIR_040'].append((m_ts[i], m_yr[i], 1, ci, max(0.40 * da, spread * 8), 'or30'))
            elif d1d and ci < m_o30l[i] and ci < m_e20[i]:
                M15S['M15_OR30_CONT_BIDIR_040'].append((m_ts[i], m_yr[i], -1, ci, max(0.40 * da, spread * 8), 'or30'))

        if 'LONC' not in dd_map[dti] and 600 <= hm <= 720:
            if d1u and h4u and ci > m_e20[i] and m_e20[i] > m_e50[i] and ci > oi and m_bp[i] >= 0.55:
                M15S['M15_LON_CONT_D1_BIDIR'].append((m_ts[i], m_yr[i], 1, ci, max(0.45 * da, spread * 8), 'lonc'))
                dd_map[dti].add('LONC')
            elif d1d and h4d and ci < m_e20[i] and m_e20[i] < m_e50[i] and ci < oi and m_bp[i] >= 0.55:
                M15S['M15_LON_CONT_D1_BIDIR'].append((m_ts[i], m_yr[i], -1, ci, max(0.45 * da, spread * 8), 'lonc'))
                dd_map[dti].add('LONC')

    print(f"\n==================== {sym} (2017-2024 STRICTLY <2025 | M5 EXACT + SPREAD {spread} + -0.04R COMM) ====================")
    for k, sigs in list(H1S.items()) + list(M15S.items()):
        df = eval_m5(sigs, m5_t, m5_o, m5_h, m5_l, m5_c, m5_hm, m5_dt, spread, comm=0.04, use_partials=True)
        print_stats(k, df)
