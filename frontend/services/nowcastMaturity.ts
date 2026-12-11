/**
 * Arrival-rate nowcast: the share of a DECIDED indent that turns into cane.
 *
 * Why this exists. The app used to learn that share only from orders whose
 * cane had finished arriving, i.e. orders at least four days old, through a
 * regression trained on past seasons' slip data. When the share moves, as it
 * does every November (about 70% to over 95% in 2026-27), that view is a week
 * behind and the app over- or under-orders by 20,000 qtl a day.
 *
 * What it does. Cane for an order arrives over about four days in a steady
 * pattern (roughly 40% on the delivery day, 25%, 17%, 10%). So an order only a
 * day or two old already says a lot: divide what has arrived so far by the
 * share that normally arrives by that age. Every order of the last two weeks
 * contributes, weighted by how much of it should have arrived and by recency.
 *
 * Tested walk-forward on two full past seasons (2024-25, 2025-26, main season,
 * gate and centres) and then, untuned, on 2026-27: requirement met 92.9% and
 * 89.4% against the plant team's 89.8% and 90.3%. The previous method scored
 * 92.3% and 85.0%. Settings below were chosen on the past seasons only.
 *
 * It needs the plant team's decided indent (the Daily Indent Pad) as the
 * indent data. The slip export changes after the day as unused slips are
 * cancelled, so a rate measured against it moves with the export time; on slip
 * data the engine keeps its previous method.
 */
import type { NormalizedIndent, NormalizedPurchase } from '../types';

export const NOWCAST = {
    /** Recency weight: an order k days older counts exp(-k / tau) as much. */
    tau: 8,
    /** How many days of orders to look back over. */
    horizonDays: 14,
    /** Orders used to learn how cane spreads over the days after delivery: this many days old. */
    lagWindowFrom: 9,
    lagWindowTo: 20,
    /**
     * Pull of a centre toward its group's rate, in quintals of weighted order.
     * A small centre with a few hundred quintals of orders a day is mostly its
     * group's rate; a large one is mostly its own.
     */
    priorQtl: 3000,
    /** Require receipts linked to at least half the recency- and arrival-weighted order volume. */
    minMatchCoverage: 0.5,
    /**
     * Season start. In the first days the mill is still starting up and takes
     * little cane, so early orders look mostly undelivered (34% on 2 Nov 2026)
     * just before more than 100% starts arriving. Each group's rate starts from
     * this prior and the season's own orders take over as they build up; its
     * weight fades to nothing over fadeDays. Chosen on the 2024-25 and 2025-26
     * start-ups: app 86-87% of the requirement met there, against 35-43% without.
     */
    seasonPrior: { rate: 1.0, weightQtl: 800000, fadeDays: 21 },
    min: 0.3,
    max: 1.6,
};

/** Used only when no order is old enough to show the spread yet (first days of a season). */
const DEFAULT_CUMULATIVE = [0.41, 0.66, 0.83, 0.93, 0.97, 0.99, 1, 1];

const DAY_MS = 86400000;
const dayNo = (d: Date) => Math.floor(d.getTime() / DAY_MS);

export interface NowcastResult {
    byCentre: Map<string, number>;
    gate: number | null;
    centre: number | null;
    matchCoverage: { gate: number; centre: number };
}

export const nowcastRates = (
    indents: NormalizedIndent[],
    purchases: NormalizedPurchase[],
    currentDate: Date,
    isGate: (centreId: string) => boolean,
    seasonStart: Date | null,
    cfg = NOWCAST,
): NowcastResult => {
    const R = dayNo(currentDate);
    const age = seasonStart ? R - dayNo(seasonStart) : Infinity;
    const priorW = cfg.seasonPrior.weightQtl * Math.max(0, 1 - age / cfg.seasonPrior.fadeDays);
    const pr = cfg.seasonPrior.rate;
    const decided = new Map<string, number>();                 // `${centre}|${day}` -> qty
    for (const i of indents) decided.set(`${i.centreId}|${dayNo(i.raisedFor)}`, (decided.get(`${i.centreId}|${dayNo(i.raisedFor)}`) || 0) + i.qty);

    // Arrivals known this morning: purchase date up to yesterday.
    const arrived = new Map<string, number[]>();               // `${centre}|${indent day}` -> qty by days after delivery (0..7)
    for (const p of purchases) {
        if (!p.raisedFor || !p.centreId) continue;
        const pd = dayNo(p.purchaseDate);
        if (pd > R - 1) continue;
        const d = dayNo(p.raisedFor);
        const lag = Math.min(Math.max(pd - d, 0), 7);
        const key = `${p.centreId}|${d}`;
        const lags = arrived.get(key) || [0, 0, 0, 0, 0, 0, 0, 0];
        lags[lag] += p.qty;
        arrived.set(key, lags);
    }

    // How cane spreads after the delivery day, per group, from orders old enough to be complete.
    const spread = (gate: boolean): number[] => {
        const tot = [0, 0, 0, 0, 0, 0, 0, 0];
        for (const [key, lags] of arrived) {
            const [c, d] = key.split('|');
            const age = R - Number(d);
            if (!decided.has(key) || age < cfg.lagWindowFrom || age > cfg.lagWindowTo || isGate(c) !== gate) continue;
            for (let k = 0; k < 8; k++) tot[k] += lags[k];
        }
        const T = tot.reduce((s, v) => s + v, 0);
        if (T <= 0) return DEFAULT_CUMULATIVE;
        let acc = 0;
        return tot.map(v => (acc += v) / T);
    };
    const cumulative = { gate: spread(true), centre: spread(false) };

    const centres = new Set<string>();
    for (const key of decided.keys()) centres.add(key.split('|')[0]);
    const contributions = new Map<string, { observed: number; exposure: number; matched: number }>();
    let gNum = 0, gDen = 0, cNum = 0, cDen = 0;
    let gMatched = 0, cMatched = 0;
    for (const c of centres) {
        const gate = isGate(c);
        const cum = gate ? cumulative.gate : cumulative.centre;
        let n = 0, dsum = 0, matched = 0;
        for (let k = 1; k <= cfg.horizonDays; k++) {
            const d = R - k;
            const x = decided.get(`${c}|${d}`) || 0;
            if (x <= 0) continue;
            const L = Math.min(k - 1, 7);
            const share = cum[L];
            if (share <= 0.05) continue;
            const w = Math.exp(-(k - 1) / cfg.tau);
            const lags = arrived.get(`${c}|${d}`);
            const seen = lags ? lags.slice(0, L + 1).reduce((s, v) => s + v, 0) : 0;
            n += w * seen;
            const exposure = w * x * share;
            dsum += exposure;
            if (seen > 0) matched += exposure;
        }
        contributions.set(c, { observed: n, exposure: dsum, matched });
        if (gate) {
            gNum += n;
            gDen += dsum;
            gMatched += matched;
        } else {
            cNum += n;
            cDen += dsum;
            cMatched += matched;
        }
    }
    const clip = (v: number) => Math.min(Math.max(v, cfg.min), cfg.max);
    const matchCoverage = { gate: gDen > 0 ? gMatched / gDen : 0, centre: cDen > 0 ? cMatched / cDen : 0 };
    const gate = matchCoverage.gate >= cfg.minMatchCoverage
        ? clip((gNum + priorW * pr) / (gDen + priorW)) : null;
    const centre = matchCoverage.centre >= cfg.minMatchCoverage
        ? clip((cNum + priorW * pr) / (cDen + priorW)) : null;
    const byCentre = new Map<string, number>();
    for (const c of centres) {
        const gateCentre = isGate(c);
        const group = gateCentre ? gate : centre;
        if (group === null) continue;
        const data = contributions.get(c);
        const dn = data?.exposure ?? 0;
        if (!data || dn === 0 || data.matched / dn < cfg.minMatchCoverage) {
            byCentre.set(c, group);
            continue;
        }
        // Each centre carries its share of the season-start prior, in proportion
        // to its weight in the group. Applied to the group alone, the prior never
        // reached the gate, which is one large centre whose own start-up orders
        // (30-50% delivered) outweighed it.
        const gDenAll = gateCentre ? gDen : cDen;
        const wPrior = priorW * (gDenAll > 0 ? dn / gDenAll : 0);
        const w = dn + cfg.priorQtl + wPrior;
        // A centre with no orders in the window has nothing of its own to say: its group's rate.
        byCentre.set(c, clip((data.observed + cfg.priorQtl * group + wPrior * pr) / w));
    }
    return { byCentre, gate, centre, matchCoverage };
};
