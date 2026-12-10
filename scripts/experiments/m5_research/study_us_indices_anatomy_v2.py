import pandas as pd
import numpy as np
from study_us_indices_v2_is import prep_symbol, eval_m5, print_stats

CUTOFF = '2025-01-01'


def analyze_asset(sym):
    m5, m15, h1, spread = prep_symbol(sym)
    m5_t = m5['t_sec'].values; m5_o = m5['open'].values; m5_h = m5['high'].values
    m5_l = m5['low'].values; m5_c = m5['close'].values; m5_hm = m5['hm'].values; m5_dt = m5['dt'].values

    # Compare M15/H1 intraday anatomy & short vs long regime conditions
    print(f"\n==================== {sym} ANATOMY & REGIME STUDY (2017-2024 strictly <2025) ====================")
    # Check hourly EET mean returns & WR across E1(17-20), E2(21-22), E3(23-24)
    h1c = h1.copy()
    h1c['ret_bp'] = (h1c['close'] / h1c['open'] - 1) * 10000
    h1c['hr'] = h1c['ts_eet'].dt.hour
    h1c['era'] = np.where(h1c['year'] <= 2020, 'E1', np.where(h1c['year'] <= 2022, 'E2', 'E3'))
    print("  Top directional/reversing H1 hours (EET):")
    for hr in sorted(h1c['hr'].unique()):
        sub = h1c[h1c['hr'] == hr]
        if len(sub) < 200: continue
        t = sub['ret_bp'].mean() / (sub['ret_bp'].std() / np.sqrt(len(sub)))
        if abs(t) >= 1.8:
            e1 = sub[sub['era'] == 'E1']['ret_bp'].mean()
            e2 = sub[sub['era'] == 'E2']['ret_bp'].mean()
            e3 = sub[sub['era'] == 'E3']['ret_bp'].mean()
            print(f"    {hr:02d}:00 | N={len(sub):4d} Mean={sub['ret_bp'].mean():+6.2f}bp t={t:+5.2f} | E1:{e1:+5.2f} E2:{e2:+5.2f} E3:{e3:+5.2f}")

    # Test wider bidirectional alpha grid across MULTIPLE exit profiles
    hc = h1['close'].values; hh = h1['high'].values; hl = h1['low'].values; ho = h1['open'].values
    h_ts = h1['t_sec'].values + 3600; h_yr = h1['year'].values; h_hm = h1['hm'].values; h_dt = h1['dt'].values
    h_da = h1['d_atr10'].values; h_pdc = h1['pdc'].values; h_pdh = h1['pdh'].values; h_pdl = h1['pdl'].values
    h_de20 = h1['de20'].values; h_de50 = h1['de50'].values
    h_e20 = h1['h1_e20'].values; h_e50 = h1['h1_e50'].values; h_atr = h1['h1_atr'].values; h_bp = h1['bp'].values
    h4_e20 = h1['h4_e20'].values; h4_e50 = h1['h4_e50'].values
    h4_hh10 = h1['h4_hh10'].values; h4_ll10 = h1['h4_ll10'].values
    h1_hh10 = h1['h1_hh10'].values; h1_ll10 = h1['h1_ll10'].values; h_sqz = h1['bb_sqz'].values
    h_rsi2 = h1['d_rsi2'].values

    mc = m15['close'].values; mh = m15['high'].values; ml = m15['low'].values; mo = m15['open'].values
    m_ts = m15['t_sec'].values + 900; m_yr = m15['year'].values; m_hm = m15['hm'].values; m_dt = m15['dt'].values
    m_da = m15['d_atr10'].values; m_pdc = m15['pdc'].values; m_pdh = m15['pdh'].values; m_pdl = m15['pdl'].values
    m_de20 = m15['de20'].values; m_de50 = m15['de50'].values; m_ro = m15['rth_o'].values
    m_o15h = m15['or15_h'].values; m_o15l = m15['or15_l'].values; m_o30h = m15['or30_h'].values; m_o30l = m15['or30_l'].values
    m_lonh = m15['lon_h'].values; m_lonl = m15['lon_l'].values; m_asiah = m15['asia_h'].values; m_asial = m15['asia_l'].values
    m_e20 = m15['e20'].values; m_e50 = m15['e50'].values; m_h1e20 = m15['h1_e20'].values; m_h1e50 = m15['h1_e50'].values
    m_h4e20 = m15['h4_e20'].values; m_h4e50 = m15['h4_e50'].values
    m_bp = m15['bp'].values; m_rsi2 = m15['d_rsi2'].values; m_nr4 = m15['is_nr4'].values

    # Build H1/M15 RSI2 & trend pullback/breakout/liquidity mechanisms
    h1_d = np.diff(hc, prepend=hc[0])
    h1_rsi2 = pd.Series(hc).diff().pipe(
        lambda d: 100 - 100 / (1 + d.clip(lower=0).ewm(alpha=0.5, adjust=False).mean() / np.maximum((-d).clip(lower=0).ewm(alpha=0.5, adjust=False).mean(), 1e-8))
    ).values
    h1_er = np.abs(pd.Series(hc) - pd.Series(hc).shift(10)) / pd.Series(np.abs(h1_d)).rolling(10).sum().replace(0, np.nan)
    h1_er = h1_er.fillna(0).values

    m15_rsi2 = pd.Series(mc).diff().pipe(
        lambda d: 100 - 100 / (1 + d.clip(lower=0).ewm(alpha=0.5, adjust=False).mean() / np.maximum((-d).clip(lower=0).ewm(alpha=0.5, adjust=False).mean(), 1e-8))
    ).values

    # Custom causal exit simulator testing different exit profiles (Partials vs Pure 1.8R/2.0R vs EOD)
    def run_profile(sigs, close_eet=None, partials=(1.5, 2.5, 4.0), frac=(0.4, 0.3, 0.3), be_after_tp1=True, max_hold_sec=48*3600):
        rows = []; avail = 0
        for (cts, yr_v, d, epx, risk, label) in sigs:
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
            sdt = m5_dt[k0]
            kk = k0
            while kk < k_end:
                if close_eet is not None and (m5_dt[kk] != sdt or m5_hm[kk] >= close_eet):
                    rem = frac[2] if t2 else ((frac[1]+frac[2]) if t1 else 1.0)
                    ex = (m5_o[kk] - 0.5 * spread) if d == 1 else (m5_o[kk] + 0.5 * spread)
                    rp += rem * max(-1.2, min(4.0, d * (ex - fill) / risk))
                    avail = m5_t[kk]; done = True; break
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

    # Candidate family 2 signals
    C = {
        'H1_PB_RTH_ALL': [],
        'H1_SQZ_BO_BIDIR': [],
        'H1_RSI2_PULLBACK_D1H4': [],
        'H1_ENGULF_TREND_RTH': [],
        'M15_1800_3BAR_PB_045': [],
        'M15_1800_3BAR_PB_WIDE055': [],
        'M15_RTH_RSI2_PULLBACK': [],
        'M15_PDHL_BO_CONT_D1H4': [],
        'M15_LON_HL_SWEEP_RTH_TRAP': [],
        'M15_ASIA_HL_SWEEP_LON': [],
        'M15_RTH_OPEN_DRIVE_D1H4': [],
        'H1_MEANREV_EXTREME_D1FLAT': [],
    }

    dd = {}; last_pb = -999; last_mr = -999
    for i in range(60, len(h1)):
        ci, oi, hi, li = hc[i], ho[i], hh[i], hl[i]
        da = h_da[i]; hm = h_hm[i]
        if not (da > 0): continue
        d1u = h_pdc[i] > h_de20[i] and h_de20[i] > h_de50[i]
        d1d = h_pdc[i] < h_de20[i] and h_de20[i] < h_de50[i]
        h4u = ci > h4_e20[i] and h4_e20[i] > h4_e50[i]
        h4d = ci < h4_e20[i] and h4_e20[i] < h4_e50[i]
        h1u = ci > h_e20[i] and h_e20[i] > h_e50[i]
        h1d = ci < h_e20[i] and h_e20[i] < h_e50[i]
        disp_b = ci > oi and h_bp[i] >= 0.45 and (ci - oi) >= 0.55 * h_atr[i]
        disp_s = ci < oi and h_bp[i] >= 0.45 and (oi - ci) >= 0.55 * h_atr[i]

        # H1 PB during US/Overlap active hours (14:00-21:00 EET open)
        if 840 <= hm <= 1260:
            pb_b = hc[i-1] < ho[i-1] and hc[i-2] < ho[i-2] and ci > hh[i-1] and ci > oi and h_bp[i] >= 0.45
            pb_s = hc[i-1] > ho[i-1] and hc[i-2] > ho[i-2] and ci < hl[i-1] and ci < oi and h_bp[i] >= 0.45
            if (pb_b and d1u and h1u) or (pb_s and d1d and h1d):
                d = 1 if pb_b else -1
                raw = ci - min(li, hl[i-1], hl[i-2]) if d == 1 else max(hi, hh[i-1], hh[i-2]) - ci
                C['H1_PB_RTH_ALL'].append((h_ts[i], h_yr[i], d, ci, min(1.0*da, max(0.50*da, raw, spread*8)), 'h1pb'))

            # H1 RSI(2) extreme Snapback aligned with D1 + H4 (pullback dip in up trend / pop in downtrend)
            if (d1u and h4u and h1_rsi2[i-1] < 15 and ci > oi and h_bp[i] >= 0.45):
                C['H1_RSI2_PULLBACK_D1H4'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, ci - min(li, hl[i-1]), spread*8), 'h1r2'))
            elif (d1d and h4d and h1_rsi2[i-1] > 85 and ci < oi and h_bp[i] >= 0.45):
                C['H1_RSI2_PULLBACK_D1H4'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, max(hi, hh[i-1]) - ci, spread*8), 'h1r2'))

            # H1 Engulfing resumption in D1+H4 trend
            eng_b = d1u and h4u and hc[i-1] < ho[i-1] and ci > ho[i-1] and disp_b
            eng_s = d1d and h4d and hc[i-1] > ho[i-1] and ci < ho[i-1] and disp_s
            if eng_b or eng_s:
                d = 1 if eng_b else -1
                raw = ci - min(li, hl[i-1]) if d == 1 else max(hi, hh[i-1]) - ci
                C['H1_ENGULF_TREND_RTH'].append((h_ts[i], h_yr[i], d, ci, min(1.0*da, max(0.55*da, raw, spread*8)), 'eng'))

        if h_sqz[i]:
            if d1u and ci > h1_hh10[i] and disp_b:
                C['H1_SQZ_BO_BIDIR'].append((h_ts[i], h_yr[i], 1, ci, max(0.55*da, spread*8), 'sqz'))
            elif d1d and ci < h1_ll10[i] and disp_s:
                C['H1_SQZ_BO_BIDIR'].append((h_ts[i], h_yr[i], -1, ci, max(0.55*da, spread*8), 'sqz'))

        # H1 chop mean reversion: when D1 flat (no E20>E50) or ER < 0.25 and price breaks H1 10-bar band cleanly & snaps back
        if 840 <= hm <= 1200 and not d1u and not d1d and i - last_mr >= 6:
            if hl[i] < h1_ll10[i] and ci > h1_ll10[i] and ci > oi and h_bp[i] >= 0.50:
                C['H1_MEANREV_EXTREME_D1FLAT'].append((h_ts[i], h_yr[i], 1, ci, max(0.50*da, ci - li, spread*8), 'mr'))
                last_mr = i
            elif hh[i] > h1_hh10[i] and ci < h1_hh10[i] and ci < oi and h_bp[i] >= 0.50:
                C['H1_MEANREV_EXTREME_D1FLAT'].append((h_ts[i], h_yr[i], -1, ci, max(0.50*da, hh[i] - ci, spread*8), 'mr'))
                last_mr = i

    dd_m = {}; last_pb = -999; last_r2 = -999
    for i in range(60, len(m15)):
        ci, oi, hi, li = mc[i], mo[i], mh[i], ml[i]
        da = m_da[i]; hm = m_hm[i]; dti = m_dt[i]
        if not (da > 0): continue
        if dti not in dd_m: dd_m[dti] = set()
        d1u = m_pdc[i] > m_de20[i] and m_de20[i] > m_de50[i]
        d1d = m_pdc[i] < m_de20[i] and m_de20[i] < m_de50[i]
        h4u = ci > m_h4e20[i] and m_h4e20[i] > m_h4e50[i]
        h4d = ci < m_h4e20[i] and m_h4e20[i] < m_h4e50[i]
        h1u = ci > m_h1e20[i] and m_h1e20[i] > m_h1e50[i]
        h1d = ci < m_h1e20[i] and m_h1e20[i] < m_h1e50[i]

        pb_b = mc[i-1] < mo[i-1] and mc[i-2] < mo[i-2] and ci > mh[i-1] and ci > oi and m_bp[i] >= 0.50
        pb_s = mc[i-1] > mo[i-1] and mc[i-2] > mo[i-2] and ci < ml[i-1] and ci < oi and m_bp[i] >= 0.50

        if 1080 <= hm <= 1290 and i - last_pb >= 8:
            if (d1u and h1u and pb_b) or (d1d and h1d and pb_s):
                d = 1 if pb_b else -1
                raw = ci - min(li, ml[i-1], ml[i-2]) if d == 1 else max(hi, mh[i-1], mh[i-2]) - ci
                C['M15_1800_3BAR_PB_045'].append((m_ts[i], m_yr[i], d, ci, min(0.85*da, max(0.45*da, raw, spread*8)), 'pb45'))
                C['M15_1800_3BAR_PB_WIDE055'].append((m_ts[i], m_yr[i], d, ci, min(0.95*da, max(0.55*da, raw, spread*8)), 'pb55'))
                last_pb = i

        if 990 <= hm <= 1260 and i - last_r2 >= 8:
            if d1u and h4u and m15_rsi2[i-1] < 10 and ci > oi and m_bp[i] >= 0.50:
                C['M15_RTH_RSI2_PULLBACK'].append((m_ts[i], m_yr[i], 1, ci, max(0.45*da, ci - min(li, ml[i-1]), spread*8), 'mr2'))
                last_r2 = i
            elif d1d and h4d and m15_rsi2[i-1] > 90 and ci < oi and m_bp[i] >= 0.50:
                C['M15_RTH_RSI2_PULLBACK'].append((m_ts[i], m_yr[i], -1, ci, max(0.45*da, max(hi, mh[i-1]) - ci, spread*8), 'mr2'))
                last_r2 = i

        if 'PDBO' not in dd_m[dti] and 990 <= hm <= 1200:
            if d1u and h4u and ci > m_pdh[i] and mc[i-1] > m_pdh[i] and ci > oi and m_bp[i] >= 0.50:
                C['M15_PDHL_BO_CONT_D1H4'].append((m_ts[i], m_yr[i], 1, ci, max(0.50*da, spread*8), 'pdbo')); dd_m[dti].add('PDBO')
            elif d1d and h4d and ci < m_pdl[i] and mc[i-1] < m_pdl[i] and ci < oi and m_bp[i] >= 0.50:
                C['M15_PDHL_BO_CONT_D1H4'].append((m_ts[i], m_yr[i], -1, ci, max(0.50*da, spread*8), 'pdbo')); dd_m[dti].add('PDBO')

        # London High/Low sweep & reverse during NY AM (16:00-18:30 EET)
        if 'LSW' not in dd_m[dti] and 960 <= hm <= 1110 and np.isfinite(m_lonh[i]) and np.isfinite(m_lonl[i]):
            wh = np.max(mh[i-3:i+1]); wl = np.min(ml[i-3:i+1])
            if wh > m_lonh[i] and ci < m_lonh[i] and ci < oi and m_bp[i] >= 0.50:
                C['M15_LON_HL_SWEEP_RTH_TRAP'].append((m_ts[i], m_yr[i], -1, ci, min(0.85*da, max(0.45*da, wh - ci, spread*8)), 'lsw'))
                dd_m[dti].add('LSW')
            elif wl < m_lonl[i] and ci > m_lonl[i] and ci > oi and m_bp[i] >= 0.50:
                C['M15_LON_HL_SWEEP_RTH_TRAP'].append((m_ts[i], m_yr[i], 1, ci, min(0.85*da, max(0.45*da, ci - wl, spread*8)), 'lsw'))
                dd_m[dti].add('LSW')

        # Asia High/Low sweep & reverse during London Open (10:00-13:00 EET)
        if 'ASW' not in dd_m[dti] and 600 <= hm <= 780 and np.isfinite(m_asiah[i]) and np.isfinite(m_asial[i]):
            wh = np.max(mh[i-3:i+1]); wl = np.min(ml[i-3:i+1])
            if wh > m_asiah[i] and ci < m_asiah[i] and ci < oi and m_bp[i] >= 0.50:
                C['M15_ASIA_HL_SWEEP_LON'].append((m_ts[i], m_yr[i], -1, ci, min(0.70*da, max(0.35*da, wh - ci, spread*8)), 'asw'))
                dd_m[dti].add('ASW')
            elif wl < m_asial[i] and ci > m_asial[i] and ci > oi and m_bp[i] >= 0.50:
                C['M15_ASIA_HL_SWEEP_LON'].append((m_ts[i], m_yr[i], 1, ci, min(0.70*da, max(0.35*da, ci - wl, spread*8)), 'asw'))
                dd_m[dti].add('ASW')

        # 16:45 RTH Open Drive with D1 + H4 alignment
        if hm == 1005 and 'OD' not in dd_m[dti]:
            if d1u and h4u and ci > m_o15h[i] and ci > oi and m_bp[i] >= 0.55:
                C['M15_RTH_OPEN_DRIVE_D1H4'].append((m_ts[i], m_yr[i], 1, ci, max(0.45*da, ci - m_o15l[i], spread*8), 'od'))
                dd_m[dti].add('OD')
            elif d1d and h4d and ci < m_o15l[i] and ci < oi and m_bp[i] >= 0.55:
                C['M15_RTH_OPEN_DRIVE_D1H4'].append((m_ts[i], m_yr[i], -1, ci, max(0.45*da, m_o15h[i] - ci, spread*8), 'od'))
                dd_m[dti].add('OD')

    # Print comparison across 3 exit profiles per signal!
    print("\n  --- PROFILE A: (1.5/2.5/4.0R, BE, 48h) ---")
    for k, sigs in C.items():
        print_stats(k, run_profile(sigs, close_eet=None, partials=(1.5, 2.5, 4.0)))
    print("\n  --- PROFILE B: (1.2/2.0/3.0R, BE, 48h) ---")
    for k, sigs in C.items():
        print_stats(k, run_profile(sigs, close_eet=None, partials=(1.2, 2.0, 3.0)))
    print("\n  --- PROFILE C: INTRADAY EOD CLOSE 22:45 EET (1.2/2.0/3.0R, BE, EOD=1365) ---")
    for k, sigs in C.items():
        print_stats(k, run_profile(sigs, close_eet=1365, partials=(1.2, 2.0, 3.0)))
    print("\n  --- PROFILE D: PURE 1.8R BRACKET (NO BE, 48h) ---")
    for k, sigs in C.items():
        print_stats(k, run_profile(sigs, close_eet=None, partials=(1.8,)))

for sym in ['SP500', 'NAS100', 'DJ30']:
    analyze_asset(sym)
