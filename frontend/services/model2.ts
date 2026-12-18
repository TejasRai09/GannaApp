/**
 * Model 2 — TRIAL. A pipeline-aware T+3 indent, checked day by day.
 *
 * The app's model sizes the T+3 indent as if that indent alone had to bring
 * T+3's requirement. Model 2 instead counts the cane already on its way for
 * T+3 (the D2–D4 tails of the indents placed before it), and the tail its own
 * indent leaves on the following days, and steers the projected yard back
 * towards standard gently (30% of the gap a day) so it does not see-saw.
 *
 * It is scored per calendar day, as soon as the day is over:
 *   cane received ON the delivery day  vs  that day's requirement.
 * No waiting for an indent's D2–D4 to arrive.
 *
 * This is open loop: every decision starts from what the plant really had —
 * the real yard used by that day's run and the plant's real earlier indents.
 * Only the T+3 indent is replaced by Model 2's.
 *
 * Same rules as the backtest in the "How the app calculates the indent"
 * document, section 15. It runs in the browser only and changes nothing.
 */
import { parseBusinessDay, parseQuintals, recordField, uniqueReceiptRows } from '../../src/domain/operatingData';
import type { CalculationRun } from '../types';

const DAY_MS = 86_400_000;
const LAGS = [-1, 0, 1, 2, 3, 4] as const;
type Lag = typeof LAGS[number];
const shift = (iso: string, days: number) =>
    new Date(Date.parse(iso + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (later: string, earlier: string) =>
    Math.round((Date.parse(later + 'T00:00:00Z') - Date.parse(earlier + 'T00:00:00Z')) / DAY_MS);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const MODEL2_SETTINGS = {
    /** Share of the projected yard gap corrected per indent. */
    yardCorrection: 0.3,
    /** Extra indent if the delivery day's projected yard would fall below this. */
    yardFloor: 10_000,
    /** Indent stays within ±40% of a normal day (requirement ÷ rate) around its base. */
    band: 0.4,
    /** Never more than 1.5 × the crushing need. */
    maxOfNeed: 1.5,
    /** Within ±20% of the previous day's indent. */
    dayToDay: 0.2,
    /** Arrival pattern of the last 7 finished indents; at least 3 needed. */
    patternIndents: 7,
    minPatternIndents: 3,
    /** Trusted from season day 11 (delivery day). */
    warmUpDays: 10,
} as const;

export interface Model2Day {
    decisionDay: string;
    deliveryDate: string;
    /** The run whose inputs were used; null when the yard file stood in. */
    runId: string | null;
    /** Crushing need for the delivery day: daily requirement × capacity × (1 − mill impact). */
    crushNeed: number;
    standard: number;
    /** Gate + centre yard the run used (closing balance of the day before the decision). */
    yard: number;
    yardDate: string | null;
    /** crushNeed + (standard − yard): the same requirement the app uses. */
    requirement: number;
    plantIndent: number | null;
    indent: number;
    /** Cane expected ON the delivery day from the other indents (mostly D2–D4 of earlier ones). */
    pipelineOnDay: number;
    /** Cane expected ON the delivery day from Model 2's own indent (its D1). */
    ownOnDay: number;
    /** Expected delivery per quintal indented, and the share of it that comes on D1. */
    rate: number;
    d1Share: number;
    /** Cane actually received on the delivery day (all indents); null until the day's purchases are in. */
    received: number | null;
    /** What would have been received that day with Model 2's indent instead of the plant's. */
    model2Received: number | null;
    /** Realised D1 delivery per quintal of the plant's indent, used for model2Received. */
    d1Realised: number | null;
}

export interface Model2Result {
    days: Model2Day[];
    scored: Model2Day[];
    totals: { requirement: number; plantAbsError: number; model2AbsError: number; days: number; model2Closer: number };
    through: string | null;
}

interface Arrivals {
    /** indent date → (days after the indent date → qty). Days before the indent date are kept as −1. */
    byIndent: Map<string, Map<number, number>>;
    byDay: Map<string, number>;
    purchaseDays: Set<string>;
    through: string | null;
}

function readArrivals(purchases: object[], today: string): Arrivals {
    const byIndent = new Map<string, Map<number, number>>();
    const byDay = new Map<string, number>();
    const purchaseDays = new Set<string>();
    let through: string | null = null;
    for (const row of uniqueReceiptRows(purchases)) {
        const purchased = parseBusinessDay(recordField(row, 'Purchase Date'));
        const qty = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
        if (!purchased || purchased >= today || qty === null) continue;
        purchaseDays.add(purchased);
        if (!through || purchased > through) through = purchased;
        byDay.set(purchased, (byDay.get(purchased) ?? 0) + qty);
        const indentDate = parseBusinessDay(recordField(row, 'Indent Date'));
        if (!indentDate) continue;
        const lag = Math.max(-1, daysBetween(purchased, indentDate));
        const lags = byIndent.get(indentDate) ?? new Map<number, number>();
        lags.set(lag, (lags.get(lag) ?? 0) + qty);
        byIndent.set(indentDate, lags);
    }
    return { byIndent, byDay, purchaseDays, through };
}

function readIndents(indents: object[]) {
    const byDay = new Map<string, number>();
    for (const row of indents) {
        const date = parseBusinessDay(recordField(row, 'Indent Date'));
        const qty = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
        if (date && qty !== null) byDay.set(date, (byDay.get(date) ?? 0) + qty);
    }
    return byDay;
}

interface Decision {
    /** The run used for this decision, or null when the yard file stands in for a day without a run. */
    run: CalculationRun | null;
    day: string;
    crushNeed: number;
    standard: number;
    yard: number;
    yardDate: string | null;
}

/**
 * The latest normal (not scenario, not wind-down) run for each decision day.
 * Days without a run use the yard file (balance dated the day before) and the
 * latest run's daily requirement, capacity and standards.
 */
function readDecisions(runs: CalculationRun[], yardRows: object[]): Map<string, Decision> {
    const decisions = new Map<string, Decision>();
    for (const run of [...runs].sort((a, b) => a.timestamp - b.timestamp)) {
        const inputs = run.inputs as Partial<CalculationRun['inputs']> | undefined;
        if (!inputs || run.isScenario || inputs.isScenario) continue;
        if ((inputs.plannedDailyIndent ?? 0) > 0) continue;
        if ((inputs.deliveryLagDays ?? 3) !== 3) continue;
        const day = parseBusinessDay(inputs.currentDate as unknown);
        const numbers = [inputs.totalDailyRequirement, inputs.plantCapacity, inputs.standardStockGate,
            inputs.standardStockCentre, inputs.availableStockGate, inputs.availableStockCentre].map(Number);
        if (!day || numbers.some(value => !Number.isFinite(value))) continue;
        const [daily, capacity, stdGate, stdCentre, yardGate, yardCentre] = numbers;
        const delivery = shift(day, 3);
        const millImpact = Math.max(0, ...(inputs.constraints ?? [])
            .filter(c => c.type === 'mill' && parseBusinessDay(c.date) === delivery && Number.isFinite(c.impactFactor))
            .map(c => clamp(c.impactFactor, 0, 1)));
        decisions.set(day, {
            run, day,
            crushNeed: Math.max(0, daily * capacity / 100) * (1 - millImpact),
            standard: stdGate + stdCentre,
            yard: yardGate + yardCentre,
            yardDate: parseBusinessDay(inputs.yardStockDate) ?? null,
        });
    }

    // Settings for days without a run come from the latest run: early runs were
    // trials with other capacities and standards.
    const like = [...decisions.values()].sort((a, b) => b.day.localeCompare(a.day))[0];
    for (const row of yardRows) {
        const dated = parseBusinessDay(recordField(row, 'Date'));
        const gate = parseQuintals(recordField(row, 'Gate'));
        const centre = parseQuintals(recordField(row, 'Centre', 'Center'));
        if (!dated || gate === null || centre === null) continue;
        const day = shift(dated, 1);
        if (decisions.has(day)) continue;
        if (!like?.run) continue;
        const inputs = like.run.inputs;
        decisions.set(day, {
            run: null, day,
            crushNeed: Math.max(0, Number(inputs.totalDailyRequirement) * Number(inputs.plantCapacity) / 100),
            standard: like.standard,
            yard: gate + centre,
            yardDate: dated,
        });
    }
    return decisions;
}

export function runModel2(
    indents: object[], purchases: object[], runs: CalculationRun[], yardRows: object[], seasonStart: string | null, today: string,
): Model2Result {
    const S = MODEL2_SETTINGS;
    const plant = readIndents(indents);
    const arrivals = readArrivals(purchases, today);
    const decisions = readDecisions(runs, yardRows);
    /** Model 2's own indents, used where the plant's is not in the indent file. */
    const own = new Map<string, number>();
    const indentOf = (date: string) => plant.get(date) ?? 0;

    /** Cane of indent j that arrived at lag k, counting only purchases on or before asOf. */
    const arrivedAt = (j: string, k: Lag, asOf: string) => {
        const lags = arrivals.byIndent.get(j);
        if (!lags) return 0;
        let sum = 0;
        for (const [lag, qty] of lags) {
            const slot = lag >= 4 ? 4 : lag;
            if (slot === k && shift(j, lag) <= asOf) sum += qty;
        }
        return sum;
    };

    const days: Model2Day[] = [];
    for (const [T, decision] of [...decisions].sort(([a], [b]) => a.localeCompare(b))) {
        const X = shift(T, 3);
        if (seasonStart && daysBetween(X, seasonStart) < S.warmUpDays) continue;
        const seen = shift(T, -1);

        // Arrival pattern: D-shares of the last 7 indents that had finished arriving by T−1.
        const finished: string[] = [];
        for (let i = 5; i < 60 && finished.length < S.patternIndents; i++) {
            const j = shift(T, -i);
            if (seasonStart && j < seasonStart) break;
            if (indentOf(j) > 0) finished.push(j);
        }
        if (finished.length < S.minPatternIndents) continue;
        const ordered = finished.reduce((sum, j) => sum + indentOf(j), 0);
        const shares = new Map<Lag, number>(LAGS.map(k => [k, finished.reduce((sum, j) => sum + arrivedAt(j, k, seen), 0) / ordered]));
        const rate7 = LAGS.reduce((sum, k) => sum + shares.get(k)!, 0);
        if (!(rate7 > 0)) continue;
        const shape = new Map<Lag, number>(LAGS.map(k => [k, shares.get(k)! / rate7]));

        // Nowcast: how the four indents still arriving are doing so far.
        const nowcast = new Map<string, number>();
        for (let i = 1; i <= 4; i++) {
            const j = shift(T, -i);
            const q = indentOf(j);
            if (q <= 0) continue;
            const upto = daysBetween(seen, j);
            const due = LAGS.filter(k => k <= upto).reduce((sum, k) => sum + shape.get(k)!, 0);
            const got = LAGS.filter(k => k <= upto).reduce((sum, k) => sum + arrivedAt(j, k, seen), 0);
            if (due > 0.3) nowcast.set(j, got / due / q);
        }
        const rate = clamp(nowcast.size ? 0.5 * rate7 + 0.5 * median([...nowcast.values()]) : rate7, 0.3, 1.6);

        const need = (d: string) => {
            const earlier = decisions.get(shift(d, -3));
            return earlier && earlier.day <= T ? earlier.crushNeed : decision.crushNeed;
        };
        const base = (d: string) => need(d) > 0 ? need(d) / rate : 0;
        const placed = (j: string) => plant.has(j) ? indentOf(j) : own.get(j) ?? base(j);
        const expected = (j: string, k: Lag, qX: number) => {
            if (j < X) {
                const q = placed(j);
                if (q <= 0) return 0;
                const r = nowcast.has(j) ? 0.5 * nowcast.get(j)! + 0.5 * rate : rate;
                return q * shape.get(k)! * r;
            }
            return (j === X ? qX : base(j)) * shape.get(k)! * rate;
        };
        const onDay = (d: string, qX: number) => LAGS.reduce((sum, k) => sum + expected(shift(d, -k), k, qX), 0);
        const project = (qX: number, upto: string) => {
            let yard = decision.yard;
            for (let d = T; d <= upto; d = shift(d, 1)) yard = Math.max(0, yard + onDay(d, qX) - need(d));
            return yard;
        };

        let q = 0;
        const needX = need(X);
        if (needX > 0) {
            const b = base(X);
            q = b + S.yardCorrection * (decision.standard - project(b, shift(X, 3))) / rate;
            const yardOnDay = project(q, X);
            if (yardOnDay < S.yardFloor) q += (S.yardFloor - yardOnDay) / (shape.get(0)! * rate);
            const normal = needX / rate;
            q = clamp(q, b - S.band * normal, b + S.band * normal);
            q = Math.min(Math.max(0, q), S.maxOfNeed * needX);
            const previous = placed(shift(X, -1));
            if (previous > 0 && need(shift(X, -1)) > 0) q = clamp(q, (1 - S.dayToDay) * previous, (1 + S.dayToDay) * previous);
        }

        own.set(X, q);
        const fromOwn = q * shape.get(0)! * rate;
        const plantIndent = plant.has(X) ? indentOf(X) : null;
        const dayOver = arrivals.purchaseDays.has(X);
        const received = dayOver ? arrivals.byDay.get(X) ?? 0 : null;
        const d1Realised = dayOver && plantIndent && plantIndent > 0 ? arrivedAt(X, 0, X) / plantIndent : null;
        const perQtl = d1Realised ?? shape.get(0)! * rate;
        days.push({
            decisionDay: T, deliveryDate: X, runId: decision.run?.id ?? null,
            crushNeed: needX, standard: decision.standard, yard: decision.yard, yardDate: decision.yardDate,
            requirement: needX + decision.standard - decision.yard,
            plantIndent, indent: q,
            pipelineOnDay: onDay(X, q) - fromOwn, ownOnDay: fromOwn,
            rate, d1Share: shape.get(0)!,
            received,
            model2Received: received === null ? null : Math.max(0, received + (q - (plantIndent ?? 0)) * perQtl),
            d1Realised,
        });
    }

    const scored = days.filter(day => day.received !== null && day.model2Received !== null && day.requirement > 0);
    const totals = scored.reduce((sum, day) => {
        const plantMiss = Math.abs(day.received! - day.requirement);
        const modelMiss = Math.abs(day.model2Received! - day.requirement);
        return {
            requirement: sum.requirement + day.requirement,
            plantAbsError: sum.plantAbsError + plantMiss,
            model2AbsError: sum.model2AbsError + modelMiss,
            days: sum.days + 1,
            model2Closer: sum.model2Closer + (modelMiss < plantMiss - 0.005 ? 1 : 0),
        };
    }, { requirement: 0, plantAbsError: 0, model2AbsError: 0, days: 0, model2Closer: 0 });

    return { days: days.reverse(), scored: scored.reverse(), totals, through: arrivals.through };
}
