import pandas as pd
import numpy as np
from study_us_indices_v2_is import prep_symbol, print_stats

CUTOFF = '2025-01-01'


def run_part2(sym):
    m5, m15, h1, spread = prep_symbol(sym)
    m5_t = m5['t_sec'].values; m5_o = m5['open'].values; m5_h = m5['high'].values
    m5_l = m5['low'].values; m5_c = m5['close'].values; m5_hm = m5['hm'].values; m5_dt = m5['dt'].values

    # Also build H4 dataframe cleanly strictly from < 2025 M5 bars
    idx_df = m5.set_index('ts')[['open', 'high', 'low', 'close']]
    h4 = idx_df.resample('4h').agg({'open': 'first', 'high': 'max', 'low': 'min', 'close': 'last'}).dropna().reset_index()
    h4['ts_eet'] = h4['ts'].dt.tz_convert('Europe/Athens')
    h4 = h4[h4['ts_eet'].dt.day_of_week < 5].reset_index(drop=True)
    h4['dt'] = h4['ts_eet'].dt.date
    h4['hm'] = h4['ts_eet'].dt.hour * 60 + h4['ts_eet'].dt.minute
    h4['year'] = h4['ts_eet'].dt.year
    h4['t_sec'] = h4['ts'].dt.as_unit('s').astype('int64')
    h4['h4_e20'] = h4['close'].ewm(span=20, adjust=False).mean()
    h4['h4_e50'] = h4['close'].ewm(span=50, adjust=False).mean()
    h4['h4_hh10'] = h4['high'].shift(1).rolling(10).max()
    h4['h4_ll10'] = h4['low'].shift(1).rolling(10).min()
    h4['bp'] = np.where((h4['high'] - h4['low']) > 0, (h4['close'] - h4['open']).abs() / (h4['high'] - h4['low']), 0.0)

    # Merge causal daily context from h1 daily lookup
    ddf = h1[['dt', 'pdh', 'pdl', 'pdc', 'd_atr10', 'de20', 'de50', 'd_rsi2', 'is_nr4']].drop_duplicates('dt')
    h4m = h4.merge(ddf, on='dt', how='inner').dropna().sort_values('ts').reset_index(drop=True)

    def sim_m5(sigs, partials=(1.2, 2.0, 3.0), frac=(0.4, 0.3, 0.3), be_after_tp1=True, max_hold_sec=72*3600):
        rows = []; avail = 0
        for (cts, yr_v, d, epx, risk) in sigs:
            if cts < avail: continue
            k0 = np.searchsorted(m5_t, cts, side='left')
            if k0 >= len(m5_t) - 3: continue
            fill = (m5_o[k0] + 0.5 * spread) if d == 1 else (m5_o[k0] - 0.5 * spread)
            sl = epx - d * risk
            use_p = len(partials) == 3
            tp1 = epx + d * partials[0] * risk
            tp2 = epx + d * partials[1] * risk if use_p else 0
            tp3 = epx + d * partials[2] * risk if use_p else 0
            t1 = t2 = be = done = False; rp = 0.0
            k_end = min(len(m5_t), np.searchsorted(m5_t, cts + max_hold_sec, side='right'))
            kk = k0
            while kk < k_end:
                bh, bl = m5_h[kk] - 0.5 * spread, m5_l[kk] - 0.5 * spread
                ah, al = m5_h[kk] + 0.5 * spread, m5_l[kk] + 0.5 * spread
                csl = fill if be else sl
                if d == 1:
                    if bl <= csl:
                        rem = frac[2] if t2 else ((frac[1]+frac[2]) if t1 else 1.0)
                        rp += rem * ((csl - fill) / risk); avail = m5_t[kk] + 300; done = True; break
                    if use_p:
                        if not t1 and bh >= tp1: rp += frac[0] * ((tp1 - fill) / risk); t1 = True; be = be_after_tp1
                        if t1 and not t2 and bh >= tp2: rp += frac[1] * ((tp2 - fill) / risk); t2 = True
                        if t1 and t2 and bh >= tp3: rp += frac[2] * ((tp3 - fill) / risk); avail = m5_t[kk] + 300; done = True; break
                    else:
                        if bh >= tp1: rp += ((tp1 - fill) / risk); avail = m5_t[kk] + 300; done = True; break
                else:
                    if ah >= csl:
                        rem = frac[2] if t2 else ((frac[1]+frac[2]) if t1 else 1.0)
                        rp += rem * ((fill - csl) / risk); avail = m5_t[kk] + 300; done = True; break
                    if use_p:
                        if not t1 and al <= tp1: rp += frac[0] * ((fill - tp1) / risk); t1 = True; be = be_after_tp1
                        if t1 and not t2 and al <= tp2: rp += frac[1] * ((fill - tp2) / risk); t2 = True
                        if t1 and t2 and al <= tp3: rp += frac[2] * ((fill - tp3) / risk); avail = m5_t[kk] + 300; done = True; break
                    else:
                        if al <= tp1: rp += ((fill - tp1) / risk); avail = m5_t[kk] + 300; done = True; break
                kk += 1
            if not done:
                kl = k_end - 1; ex = (m5_c[kl] - 0.5 * spread) if d == 1 else (m5_c[kl] + 0.5 * spread)
                rem = frac[2] if t2 else ((frac[1]+frac[2]) if t1 else 1.0)
                rp += rem * (d * (ex - fill) / risk); avail = m5_t[kl] + 300
            rows.append({'y': int(yr_v), 'd': int(d), 'r': rp - 0.04})
        return pd.DataFrame(rows)

    S = {
        'H4_3BAR_PB_BIDIR': [],
        'H4_ENGULF_TREND_BIDIR': [],
        'H4_MEANREV_EXTREME_ALL': [],
        'H4_MEANREV_EXTREME_FLAT': [],
        'H1_MR_H1HL10_ALL': [],
        'H1_MR_H1HL10_NOTREND': [],
        'H1_MR_H1HL20_ALL': [],
        'H1_MR_PDHL_SWEEP_RTH': [],
        'H1_MR_PDHL_SWEEP_ALL': [],
        'H1_BB_REV_RTH': [],
        'H1_SQZ_NR_EXP_BIDIR': [],
        'H1_D1_NR4_BO_BIDIR': [],
        'H1_PB_RTH_STRICT': [],
        'H1_NY_AM_REV_1600_1800': [],
    }

    # H4 loop
    h4c = h4m['close'].values; h4h = h4m['high'].values; h4l = h4m['low'].values; h4o = h4m['open'].values
    h4_ts = h4m['t_sec'].values + 14400; h4_yr = h4m['year'].values; h4_da = h4m['d_atr10'].values
    h4_pdc = h4m['pdc'].values; h4_de20 = h4m['de20'].values; h4_de50 = h4m['de50'].values
    h4_e20 = h4m['h4_e20'].values; h4_e50 = h4m['h4_e50'].values
    h4_hh10 = h4m['h4_hh10'].values; h4_ll10 = h4m['h4_ll10'].values; h4_bp = h4m['bp'].values
    for i in range(60, len(h4m)):
        ci, oi, hi, li = h4c[i], h4o[i], h4h[i], h4l[i]
        da = h4_da[i]
        if not (da > 0): continue
        d1u = h4_pdc[i] > h4_de20[i] and h4_de20[i] > h4_de50[i]
        d1d = h4_pdc[i] < h4_de20[i] and h4_de20[i] < h4_de50[i]
        h4u = ci > h4_e20[i] and h4_e20[i] > h4_e50[i]
        h4d = ci < h4_e20[i] and h4_e20[i] < h4_e50[i]

        pb_b = h4c[i-1] < h4o[i-1] and h4c[i-2] < h4o[i-2] and ci > h4h[i-1] and ci > oi and h4_bp[i] >= 0.45
        pb_s = h4c[i-1] > h4o[i-1] and h4c[i-2] > h4o[i-2] and ci < h4l[i-1] and ci < oi and h4_bp[i] >= 0.45
        if (pb_b and d1u and h4u) or (pb_s and d1d and h4d):
            d = 1 if pb_b else -1
            raw = ci - min(li, h4l[i-1], h4l[i-2]) if d == 1 else max(hi, h4h[i-1], h4h[i-2]) - ci
            S['H4_3BAR_PB_BIDIR'].append((h4_ts[i], h4_yr[i], d, ci, min(1.5*da, max(0.65*da, raw, spread*8))))

        eb = d1u and h4u and h4c[i-1] < h4o[i-1] and ci > h4o[i-1] and ci > oi and h4_bp[i] >= 0.50
        es = d1d and h4d and h4c[i-1] > h4o[i-1] and ci < h4o[i-1] and ci < oi and h4_bp[i] >= 0.50
        if eb or es:
            d = 1 if eb else -1
            raw = ci - min(li, h4l[i-1]) if d == 1 else max(hi, h4h[i-1]) - ci
            S['H4_ENGULF_TREND_BIDIR'].append((h4_ts[i], h4_yr[i], d, ci, min(1.5*da, max(0.65*da, raw, spread*8))))

        if hl_rev := (li < h4_ll10[i] and ci > h4_ll10[i] and ci > oi and h4_bp[i] >= 0.45):
            S['H4_MEANREV_EXTREME_ALL'].append((h4_ts[i], h4_yr[i], 1, ci, max(0.65*da, ci - li, spread*8)))
            if not d1u and not d1d:
                S['H4_MEANREV_EXTREME_FLAT'].append((h4_ts[i], h4_yr[i], 1, ci, max(0.65*da, ci - li, spread*8)))
        elif hh_rev := (hi > h4_hh10[i] and ci < h4_hh10[i] and ci < oi and h4_bp[i] >= 0.45):
            S['H4_MEANREV_EXTREME_ALL'].append((h4_ts[i], h4_yr[i], -1, ci, max(0.65*da, hi - ci, spread*8)))
            if not d1u and not d1d:
                S['H4_MEANREV_EXTREME_FLAT'].append((h4_ts[i], h4_yr[i], -1, ci, max(0.65*da, hi - ci, spread*8)))

    # H1 extended exploration
    hc = h1['close'].values; hh = h1['high'].values; hl = h1['low'].values; ho = h1['open'].values
    h_ts = h1['t_sec'].values + 3600; h_yr = h1['year'].values; h_hm = h1['hm'].values; h_dt = h1['dt'].values
    h_da = h1['d_atr10'].values; h_pdc = h1['pdc'].values; h_pdh = h1['pdh'].values; h_pdl = h1['pdl'].values
    h_de20 = h1['de20'].values; h_de50 = h1['de50'].values; h_nr4 = h1['is_nr4'].values
    h_e20 = h1['h1_e20'].values; h_e50 = h1['h1_e50'].values; h_atr = h1['h1_atr'].values; h_bp = h1['bp'].values
    h4_e20 = h1['h4_e20'].values; h4_e50 = h1['h4_e50'].values
    h1_hh10 = h1['h1_hh10'].values; h1_ll10 = h1['h1_ll10'].values; h_sqz = h1['bb_sqz'].values
    h1_hh20 = pd.Series(hh).shift(1).rolling(20).max().values
    h1_ll20 = pd.Series(hl).shift(1).rolling(20).min().values
    h1_bb_mid = h1['bb_mid'].values; h1_bb_sd = h1['bb_sd'].values

    last_mr10 = -999; last_mr20 = -999; last_bb = -999; dd = {}
    for i in range(60, len(h1)):
        ci, oi, hi, li = hc[i], ho[i], hh[i], hl[i]
        da = h_da[i]; hm = h_hm[i]; dti = h_dt[i]
        if not (da > 0): continue
        if dti not in dd: dd[dti] = set()
        d1u = h_pdc[i] > h_de20[i] and h_de20[i] > h_de50[i]
        d1d = h_pdc[i] < h_de20[i] and h_de20[i] < h_de50[i]
        h4u = ci > h4_e20[i] and h4_e20[i] > h4_e50[i]
        h4d = ci < h4_e20[i] and h4_e20[i] < h4_e50[i]
        h1u = ci > h_e20[i] and h_e20[i] > h_e50[i]
        h1d = ci < h_e20[i] and h_e20[i] < h_e50[i]

        # 1. H1 10-bar & 20-bar false break mean-reversion (US/London active 09:00-20:00 EET open)
        if 540 <= hm <= 1200 and i - last_mr10 >= 6:
            if li < h1_ll10[i] and ci > h1_ll10[i] and ci > oi and h_bp[i] >= 0.48:
                S['H1_MR_H1HL10_ALL'].append((h_ts[i], h_yr[i], 1, ci, max(0.50*da, ci - li, spread*8)))
                if not d1u and not d1d:
                    S['H1_MR_H1HL10_NOTREND'].append((h_ts[i], h_yr[i], 1, ci, max(0.50*da, ci - li, spread*8)))
                last_mr10 = i
            elif hi > h1_hh10[i] and ci < h1_hh10[i] and ci < oi and h_bp[i] >= 0.48:
                S['H1_MR_H1HL10_ALL'].append((h_ts[i], h_yr[i], -1, ci, max(0.50*da, hi - ci, spread*8)))
                if not d1u and not d1d:
                    S['H1_MR_H1HL10_NOTREND'].append((h_ts[i], h_yr[i], -1, ci, max(0.50*da, hi - ci, spread*8)))
                last_mr10 = i

        if 540 <= hm <= 1200 and i - last_mr20 >= 6 and np.isfinite(h1_hh20[i]):
            if li < h1_ll20[i] and ci > h1_ll20[i] and ci > oi and h_bp[i] >= 0.45:
                S['H1_MR_H1HL20_ALL'].append((h_ts[i], h_yr[i], 1, ci, max(0.50*da, ci - li, spread*8)))
                last_mr20 = i
            elif hi > h1_hh20[i] and ci < h1_hh20[i] and ci < oi and h_bp[i] >= 0.45:
                S['H1_MR_H1HL20_ALL'].append((h_ts[i], h_yr[i], -1, ci, max(0.50*da, hi - ci, spread*8)))
                last_mr20 = i

        # 2. H1 PDH/PDL Sweep & Reclaim on H1 Close
        if 'H1PD' not in dd[dti]:
            if li < h_pdl[i] and ci > h_pdl[i] and ci > oi and h_bp[i] >= 0.45:
                S['H1_MR_PDHL_SWEEP_ALL'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, ci - li, spread*8)))
                if 840 <= hm <= 1200:
                    S['H1_MR_PDHL_SWEEP_RTH'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, ci - li, spread*8)))
                dd[dti].add('H1PD')
            elif hi > h_pdh[i] and ci < h_pdh[i] and ci < oi and h_bp[i] >= 0.45:
                S['H1_MR_PDHL_SWEEP_ALL'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, hi - ci, spread*8)))
                if 840 <= hm <= 1200:
                    S['H1_MR_PDHL_SWEEP_RTH'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, hi - ci, spread*8)))
                dd[dti].add('H1PD')

        # 3. H1 Bollinger 2-sigma Overextension Fade back inside band during RTH
        if 840 <= hm <= 1200 and i - last_bb >= 6 and np.isfinite(h1_bb_mid[i]) and h1_bb_sd[i] > 0:
            up = h1_bb_mid[i] + 2.0 * h1_bb_sd[i]
            dn = h1_bb_mid[i] - 2.0 * h1_bb_sd[i]
            if li < dn and ci > dn and ci > oi and h_bp[i] >= 0.45:
                S['H1_BB_REV_RTH'].append((h_ts[i], h_yr[i], 1, ci, max(0.50*da, ci - li, spread*8)))
                last_bb = i
            elif hi > up and ci < up and ci < oi and h_bp[i] >= 0.45:
                S['H1_BB_REV_RTH'].append((h_ts[i], h_yr[i], -1, ci, max(0.50*da, hi - ci, spread*8)))
                last_bb = i

        # 4. H1 Squeeze Breakout (any regime with H1 + H4 alignment vs D1)
        if h_sqz[i]:
            disp_b = ci > oi and h_bp[i] >= 0.48 and (ci - oi) >= 0.55 * h_atr[i]
            disp_s = ci < oi and h_bp[i] >= 0.48 and (oi - ci) >= 0.55 * h_atr[i]
            if h4u and ci > h1_hh10[i] and disp_b:
                S['H1_SQZ_NR_EXP_BIDIR'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, spread*8)))
            elif h4d and ci < h1_ll10[i] and disp_s:
                S['H1_SQZ_NR_EXP_BIDIR'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, spread*8)))

        # 5. H1 D1-NR4 Breakout
        if h_nr4[i] and 'H1NR' not in dd[dti] and 900 <= hm <= 1200:
            if d1u and ci > h_pdh[i] and hc[i-1] <= h_pdh[i] and ci > oi and h_bp[i] >= 0.45:
                S['H1_D1_NR4_BO_BIDIR'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, spread*8)))
                dd[dti].add('H1NR')
            elif d1d and ci < h_pdl[i] and hc[i-1] >= h_pdl[i] and ci < oi and h_bp[i] >= 0.45:
                S['H1_D1_NR4_BO_BIDIR'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, spread*8)))
                dd[dti].add('H1NR')

        # 6. H1 Pullback Strict (D1 + H4 + H1 all aligned, RTH 15:00-20:00 EET open)
        if 900 <= hm <= 1200:
            pb_b = hc[i-1] < ho[i-1] and hc[i-2] < ho[i-2] and ci > hh[i-1] and ci > oi and h_bp[i] >= 0.45
            pb_s = hc[i-1] > ho[i-1] and hc[i-2] > ho[i-2] and ci < hl[i-1] and ci < oi and h_bp[i] >= 0.45
            if (d1u and h4u and h1u and pb_b) or (d1d and h4d and h1d and pb_s):
                d = 1 if pb_b else -1
                raw = ci - min(li, hl[i-1], hl[i-2]) if d == 1 else max(hi, hh[i-1], hh[i-2]) - ci
                S['H1_PB_RTH_STRICT'].append((h_ts[i], h_yr[i], d, ci, min(1.0*da, max(0.55*da, raw, spread*8))))

        # 7. NY AM H1 Reversal at 16:00-18:00 EET open (fading 3-bar extreme stretch inside H1)
        if 960 <= hm <= 1080 and 'NYAM' not in dd[dti]:
            up_stretch = hc[i-1] > ho[i-1] and hc[i-2] > ho[i-2] and hc[i-3] > ho[i-3] and ci < ho[i-1] and ci < oi and h_bp[i] >= 0.50
            dn_stretch = hc[i-1] < ho[i-1] and hc[i-2] < ho[i-2] and hc[i-3] < ho[i-3] and ci > ho[i-1] and ci > oi and h_bp[i] >= 0.50
            if up_stretch:
                S['H1_NY_AM_REV_1600_1800'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, hi - ci, spread*8))); dd[dti].add('NYAM')
            elif dn_stretch:
                S['H1_NY_AM_REV_1600_1800'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, ci - li, spread*8))); dd[dti].add('NYAM')

    print(f"\n==================== {sym} PART-2 H4/H1 SYMMETRIC PROBES (2017-2024 <2025) ====================")
    print("  --- Profile B (1.2/2.0/3.0R) ---")
    for k, sigs in S.items():
        print_stats(k, sim_m5(sigs, partials=(1.2, 2.0, 3.0)))
    print("  --- Profile D (Pure 1.8R Bracket) ---")
    for k, sigs in S.items():
        print_stats(k, sim_m5(sigs, partials=(1.8,)))

for sym in ['SP500', 'NAS100', 'DJ30']:
    run_part2(sym)
