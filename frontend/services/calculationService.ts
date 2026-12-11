import { parseBusinessDay, parseQuintals, receiptIdentity } from '../../src/domain/operatingData';

import type { 
    CalculationResults, 
    DWeights,
    NormalizedBonding,
    NormalizedIndent,
    NormalizedPurchase,
    ClosedIndentAnalysis,
    CenterDWeights,
    ForecastBreakdownRow,
    ForecastContribution,
    OpenIndentMatrixData,
    OpenIndentMatrixRow,
    OpenIndentMatrixEntry,
    IndentCalculationBreakdownRow,
    Bonding,
    Indent,
    Purchase,
    IndentResultRow,
    CalculationInputs,
    RiskAnalysisItem
} from '../types';
import { parseDate, addDays, isSameDay, formatDateGB } from './dateUtils';
import { getBandResult, getOverallBand, getWeekOfSeason, getPhase, type BandPhase } from './bandService';
import { blendedMaturity } from './mlMaturityService';
import { NOWCAST, nowcastRates } from './nowcastMaturity';


/**
 * Finds a value in an object by checking a list of possible keys.
 * The comparison is case-insensitive and ignores spaces.
 * @param row The object to search in.
 * @param possibleKeys An array of possible keys to look for.
 * @returns The value found, or undefined if no key matches.
 */
const findValue = (row: { [key: string]: any }, possibleKeys: string[]): string | undefined => {
    const actualKeysMap: { [normalizedKey: string]: string } = {};
    for (const key in row) {
        if (Object.prototype.hasOwnProperty.call(row, key)) {
            actualKeysMap[key.toLowerCase().replace(/\s/g, '')] = key;
        }
    }

    for (const pKey of possibleKeys) {
        const normalizedPKey = pKey.toLowerCase().replace(/\s/g, '');
        if (actualKeysMap[normalizedPKey]) {
            const value = row[actualKeysMap[normalizedPKey]];
            return value !== null && value !== undefined ? String(value) : undefined;
        }
    }
    return undefined;
};


// --- Data Normalization ---
const parseInputDay = (value: unknown) => {
    const day = parseBusinessDay(value);
    return day ? new Date(day + 'T00:00:00Z') : null;
};

const normalizeIndents = (data: any[], centerMapping: { [key: string]: string }): NormalizedIndent[] => {
    const indentMap = new Map<string, { centreId: string; raisedFor: Date; qty: number }>(); // key: 'centreId-dateISO'

    for (const row of data) {
        const originalCentreId = findValue(row, ['Code', 'c_Code'])?.trim();
        if (!originalCentreId) continue;

        const centreId = centerMapping[originalCentreId] || originalCentreId;
        const raisedFor = parseInputDay(findValue(row, ['Indent Date']));
        const qty = (parseQuintals(findValue(row, ['Qty in Qtls', 'Qty'])) ?? 0);

        if (centreId && raisedFor && qty > 0) {
            const key = `${centreId}-${raisedFor.toISOString()}`;
            const existing = indentMap.get(key);
            if (existing) {
                existing.qty += qty;
            } else {
                indentMap.set(key, { centreId, raisedFor, qty });
            }
        }
    }

    return Array.from(indentMap.values());
};

const normalizePurchases = (data: any[], centerMapping: { [key: string]: string }): NormalizedPurchase[] => {
    const seen = new Set<string>();
    return data.filter(row => {
        const identity = receiptIdentity(row);
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
    }).map(row => {
        const originalCentreId = findValue(row, ['Code', 'c_Code'])?.trim();
        const centreId = originalCentreId ? (centerMapping[originalCentreId] || originalCentreId) : undefined;
        return {
            centreId: centreId,
            purchaseDate: parseInputDay(findValue(row, ['Purchase Date'])),
            raisedFor: parseInputDay(findValue(row, ['Indent Date'])),
            qty: (parseQuintals(findValue(row, ['Qty in Qtls', 'Qty'])) ?? 0)
        };
    }).filter(item => 
        item.centreId && 
        item.purchaseDate && 
        typeof item.qty === 'number' && item.qty > 0
    ) as NormalizedPurchase[];
};

const normalizeBonding = (data: any[], centerMapping: { [key: string]: string }, gatePattern = 'GATE'): NormalizedBonding[] => {
    const bondingByCenter = new Map<string, { name: string; qty: number; isGate: boolean }>();
    data.forEach(row => {
        const originalId = findValue(row, ['Code', 'c_Code'])?.trim();
        if (!originalId) return;

        const id = centerMapping[originalId] || originalId;
        const name = findValue(row, ['Center', 'Center Name'])?.trim();
        const qtyStr = findValue(row, ['Bonding']);
        const qty = (parseQuintals(qtyStr) ?? 0);

        if (id && name && qty > 0) {
            const existing = bondingByCenter.get(id) || { name, qty: 0, isGate: false };
            existing.qty += qty;
            // Gate-ness is a property of EVERY row folded into this centre, not
            // of whichever name happened to be read first. The mill maps six
            // "GATE (…)" collection points into code 1; when code 1 was itself
            // renamed from "GATE" to "Mill A1", the first name stopped matching
            // and the mill gate silently stopped being treated as a gate —
            // taking the gate yard-stock standard and the GATE recommendation
            // with it.
            existing.isGate = existing.isGate
                || name.toUpperCase().trim().includes(gatePattern.toUpperCase().trim());
            bondingByCenter.set(id, existing);
        }
    });
    return Array.from(bondingByCenter.entries()).map(([centreId, data]) => ({
        centreId,
        centreName: data.name,
        qty: data.qty,
        isGate: data.isGate,
    }));
};

interface MaturityWeightsResult {
    centerWeights: Map<string, DWeights>;
    globalWeights: DWeights;
    closedIndentAnalysis: ClosedIndentAnalysis[]; // For T-7 to T-4 UI Tab
    centerDWeights: CenterDWeights[];
    maturityAnalysisPurchases: NormalizedPurchase[];
    fullSeasonAnalysis: ClosedIndentAnalysis[]; // For New Full Maturity Tab
    seasonDWeights: CenterDWeights[]; // For New Full Maturity Tab
    // ML layer lag features (all from CLOSED data only — no leakage)
    mlLagCentreRecent: Map<string, number>; // centre maturity over closed deliveries T-7..T-4
    mlLagCentreLong: Map<string, number>;   // centre maturity over deliveries T-18..T-4
    mlLagPlantRecent: number | null;        // plant-wide maturity over closed deliveries T-7..T-4
}

/**
 * Calculates an average of ratios, but only includes entries where the ratio is > 0.
 * Behaves like AVERAGEIF(range, ">0") in Excel.
 */
const calculateAverageOfPositiveRatios = (
    analyses: ClosedIndentAnalysis[], 
    key: 'd1' | 'd2' | 'd3' | 'd4'
): number => {
    const purchaseKey = `${key}Purchases` as keyof ClosedIndentAnalysis;
    if (!analyses || analyses.length === 0) return 0;

    const positiveRatios = analyses
        .map(a => a.indentQty > 0 ? (a[purchaseKey] as number) / a.indentQty : 0)
        .filter(r => isFinite(r) && r > 0);

    if (positiveRatios.length === 0) return 0;

    const sumOfRatios = positiveRatios.reduce((sum, ratio) => sum + ratio, 0);
    return sumOfRatios / positiveRatios.length;
};

const analyzeIndentMaturity = (
    indent: NormalizedIndent,
    relevantPurchases: NormalizedPurchase[],
    bondingMap: Map<string, string>,
    isFullSeasonLogic: boolean = false
): ClosedIndentAnalysis => {
    let d1Sum = 0, d2Sum = 0, d3Sum = 0, d4Sum = 0;
    const MS_PER_DAY = 1000 * 3600 * 24;
    const utcIndent = Date.UTC(indent.raisedFor.getUTCFullYear(), indent.raisedFor.getUTCMonth(), indent.raisedFor.getUTCDate());

    for (const p of relevantPurchases) {
        const utcPurchase = Date.UTC(p.purchaseDate.getUTCFullYear(), p.purchaseDate.getUTCMonth(), p.purchaseDate.getUTCDate());
        const dayDiff = (utcPurchase - utcIndent) / MS_PER_DAY;

        if (isFullSeasonLogic) {
            // Strict day-by-day logic for the Full Maturity Analysis tab
            if (dayDiff === 0) d1Sum += p.qty;
            else if (dayDiff === 1) d2Sum += p.qty;
            else if (dayDiff === 2) d3Sum += p.qty;
            else if (dayDiff === 3) d4Sum += p.qty;
            // Any other dayDiff is ignored for this specific view
        } else {
            // Standard cumulative logic for the main forecast engine
            if (dayDiff <= 0) d1Sum += p.qty;
            else if (dayDiff === 1) d2Sum += p.qty;
            else if (dayDiff === 2) d3Sum += p.qty;
            else if (dayDiff >= 3) d4Sum += p.qty;
        }
    }

    return {
        centreId: indent.centreId,
        centreName: bondingMap.get(indent.centreId) || 'Unknown',
        raisedFor: indent.raisedFor,
        indentQty: indent.qty,
        d1Purchases: d1Sum,
        d2Purchases: d2Sum,
        d3Purchases: d3Sum,
        d4Purchases: d4Sum,
        totalPurchases: d1Sum + d2Sum + d3Sum + d4Sum
    };
};

const deriveMaturityWeights = (
    indents: NormalizedIndent[], 
    purchases: NormalizedPurchase[], 
    bonding: NormalizedBonding[],
    currentDate: Date,
    plantStartDate: Date,
    // Below this recent D-weight, fall back to the season average. A centre
    // with almost no recent deliveries would otherwise read as a near-zero
    // delivery rate and be ordered enormous quantities.
    dweightFallbackThreshold = 0.1
): MaturityWeightsResult => {
    const bondingMap = new Map(bonding.map(b => [b.centreId, b.centreName]));
    
    const purchasesByIndent = new Map<string, NormalizedPurchase[]>();
    for (const p of purchases) {
        if (p.raisedFor) {
            const key = `${p.centreId}-${p.raisedFor.toISOString()}`;
            if (!purchasesByIndent.has(key)) purchasesByIndent.set(key, []);
            purchasesByIndent.get(key)!.push(p);
        }
    }

    const t_minus_4 = addDays(currentDate, -4);
    // A "closed" indent is one where the D4 purchase window has passed.
    // The D4 purchase for a T-4 indent happens on T-1, so indents <= T-4 are closed.
    const closedIndents = indents.filter(indent => indent.raisedFor <= t_minus_4);

    // This is for the "Full Maturity" tab. It uses ALL indents for the season (not just closed ones)
    // and calls the analysis function with isFullSeasonLogic = true.
    const fullSeasonAnalysis = indents
        .filter(indent => indent.raisedFor >= plantStartDate)
        .map(indent => analyzeIndentMaturity(indent, purchasesByIndent.get(`${indent.centreId}-${indent.raisedFor.toISOString()}`) || [], bondingMap, true));

    // This is for the main forecast engine and the "Recent Maturity" tab.
    // It only uses recent CLOSED indents and calls the analysis function with the default logic (isFullSeasonLogic = false).
    const t_minus_7 = addDays(currentDate, -7);
    const recentClosedIndents = closedIndents.filter(indent => indent.raisedFor >= t_minus_7);
    const closedIndentAnalysis = recentClosedIndents.map(indent => analyzeIndentMaturity(indent, purchasesByIndent.get(`${indent.centreId}-${indent.raisedFor.toISOString()}`) || [], bondingMap));
    
    const centerDWeights: CenterDWeights[] = [];
    const centerWeights = new Map<string, DWeights>();

    for (const center of bonding) {
        const recentAnalyses = closedIndentAnalysis.filter(a => a.centreId === center.centreId);
        const seasonAnalyses = fullSeasonAnalysis.filter(a => a.centreId === center.centreId);
        
        const recent_avg_d1 = recentAnalyses.reduce((sum, a) => sum + (a.indentQty > 0 ? a.d1Purchases / a.indentQty : 0), 0) / (recentAnalyses.length || 1);
        const recent_avg_d2 = recentAnalyses.reduce((sum, a) => sum + (a.indentQty > 0 ? a.d2Purchases / a.indentQty : 0), 0) / (recentAnalyses.length || 1);
        const recent_avg_d3 = recentAnalyses.reduce((sum, a) => sum + (a.indentQty > 0 ? a.d3Purchases / a.indentQty : 0), 0) / (recentAnalyses.length || 1);
        const recent_avg_d4 = recentAnalyses.reduce((sum, a) => sum + (a.indentQty > 0 ? a.d4Purchases / a.indentQty : 0), 0) / (recentAnalyses.length || 1);

        const season_avg_d1 = calculateAverageOfPositiveRatios(seasonAnalyses, 'd1');
        const season_avg_d2 = calculateAverageOfPositiveRatios(seasonAnalyses, 'd2');
        const season_avg_d3 = calculateAverageOfPositiveRatios(seasonAnalyses, 'd3');
        const season_avg_d4 = calculateAverageOfPositiveRatios(seasonAnalyses, 'd4');
        
        const d1 = recent_avg_d1 < dweightFallbackThreshold ? season_avg_d1 : recent_avg_d1;
        const d2 = recent_avg_d2 < dweightFallbackThreshold ? season_avg_d2 : recent_avg_d2;
        const d3 = recent_avg_d3 < dweightFallbackThreshold ? season_avg_d3 : recent_avg_d3;
        const d4 = recent_avg_d4 < dweightFallbackThreshold ? season_avg_d4 : recent_avg_d4;

        const weights = { d1, d2, d3, d4 };
        centerWeights.set(center.centreId, weights);
        
        centerDWeights.push({
            centreId: center.centreId, centreName: center.centreName,
            ...weights,
            d1_fallback_used: recent_avg_d1 < dweightFallbackThreshold, recent_avg_d1,
            d2_fallback_used: recent_avg_d2 < dweightFallbackThreshold, recent_avg_d2,
            d3_fallback_used: recent_avg_d3 < dweightFallbackThreshold, recent_avg_d3,
            d4_fallback_used: recent_avg_d4 < dweightFallbackThreshold, recent_avg_d4,
        });
    }

    const seasonDWeights: CenterDWeights[] = bonding.map(center => {
        const seasonAnalyses = fullSeasonAnalysis.filter(a => a.centreId === center.centreId);
        return {
            centreId: center.centreId, centreName: center.centreName,
            d1: calculateAverageOfPositiveRatios(seasonAnalyses, 'd1'),
            d2: calculateAverageOfPositiveRatios(seasonAnalyses, 'd2'),
            d3: calculateAverageOfPositiveRatios(seasonAnalyses, 'd3'),
            d4: calculateAverageOfPositiveRatios(seasonAnalyses, 'd4'),
        };
    });
    
    // FIX: Changed `recentClosedIndents` to `closedIndentAnalysis` to correctly access `d*Purchases` and `indentQty` properties.
    const globalWeights = {
        d1: closedIndentAnalysis.reduce((s,a) => s+a.d1Purchases, 0) / closedIndentAnalysis.reduce((s,a) => s+a.indentQty, 1),
        d2: closedIndentAnalysis.reduce((s,a) => s+a.d2Purchases, 0) / closedIndentAnalysis.reduce((s,a) => s+a.indentQty, 1),
        d3: closedIndentAnalysis.reduce((s,a) => s+a.d3Purchases, 0) / closedIndentAnalysis.reduce((s,a) => s+a.indentQty, 1),
        d4: closedIndentAnalysis.reduce((s,a) => s+a.d4Purchases, 0) / closedIndentAnalysis.reduce((s,a) => s+a.indentQty, 1),
    };
    
    // ── ML layer lag features (closed data only, matching how the model was trained) ──
    // Recent: total maturity (all linked purchases / indent qty) over the T-7..T-4 closed set.
    const mlLagCentreRecent = new Map<string, number>();
    let mlLagPlantRecent: number | null = null;
    {
        const agg = new Map<string, { p: number; q: number }>();
        let plantP = 0, plantQ = 0;
        for (const a of closedIndentAnalysis) {
            const e = agg.get(a.centreId) || { p: 0, q: 0 };
            e.p += a.totalPurchases; e.q += a.indentQty;
            agg.set(a.centreId, e);
            plantP += a.totalPurchases; plantQ += a.indentQty;
        }
        for (const [id, e] of agg) {
            if (e.q > 0) mlLagCentreRecent.set(id, e.p / e.q);
        }
        if (plantQ > 0) mlLagPlantRecent = plantP / plantQ;
    }

    // Long: same ratio over deliveries T-18..T-4 (a longer trend window, still fully closed).
    const t_minus_18 = addDays(currentDate, -18);
    const longClosedIndents = closedIndents.filter(indent => indent.raisedFor >= t_minus_18);
    const longAnalysis = longClosedIndents.map(indent =>
        analyzeIndentMaturity(indent, purchasesByIndent.get(`${indent.centreId}-${indent.raisedFor.toISOString()}`) || [], bondingMap));
    const mlLagCentreLong = new Map<string, number>();
    {
        const agg = new Map<string, { p: number; q: number }>();
        for (const a of longAnalysis) {
            const e = agg.get(a.centreId) || { p: 0, q: 0 };
            e.p += a.totalPurchases; e.q += a.indentQty;
            agg.set(a.centreId, e);
        }
        for (const [id, e] of agg) {
            if (e.q > 0) mlLagCentreLong.set(id, e.p / e.q);
        }
    }

    return { centerWeights, globalWeights, closedIndentAnalysis, centerDWeights, maturityAnalysisPurchases: purchases, fullSeasonAnalysis, seasonDWeights,
             mlLagCentreRecent, mlLagCentreLong, mlLagPlantRecent };
};


const calculateForecasts = (indents: NormalizedIndent[], centerWeights: Map<string, DWeights>, currentDate: Date, bonding: NormalizedBonding[], deliveryLagDays = 3): { forecastBreakdown: ForecastBreakdownRow[], totalForecastT3: number } => {
    // Cane already on its way to the delivery day, from orders placed earlier.
    // The lookback is relative to the DELIVERY day, not to today: an order for
    // the day before delivery lands its d2 portion on it, two days before its
    // d3, three days before its d4. That is the shape of the four-bucket
    // D-weight model and is independent of how far ahead orders are placed.
    const deliveryDate = addDays(currentDate, deliveryLagDays);
    const minus_1 = addDays(deliveryDate, -1);
    const minus_2 = addDays(deliveryDate, -2);
    const minus_3 = addDays(deliveryDate, -3);

    let totalForecastT3 = 0;
    const forecastBreakdown = bonding.map(b => {
        const weights = centerWeights.get(b.centreId) || {d1:0,d2:0,d3:0,d4:0};
        const indent_t2 = indents.find(i => i.centreId === b.centreId && isSameDay(i.raisedFor, minus_1));
        const indent_t1 = indents.find(i => i.centreId === b.centreId && isSameDay(i.raisedFor, minus_2));
        const indent_t0 = indents.find(i => i.centreId === b.centreId && isSameDay(i.raisedFor, minus_3));

        const d2_contribution: ForecastContribution = { indentDate: indent_t2?.raisedFor ?? null, indentQty: indent_t2?.qty || 0, weight: weights.d2, result: (indent_t2?.qty || 0) * weights.d2 };
        const d3_contribution: ForecastContribution = { indentDate: indent_t1?.raisedFor ?? null, indentQty: indent_t1?.qty || 0, weight: weights.d3, result: (indent_t1?.qty || 0) * weights.d3 };
        const d4_contribution: ForecastContribution = { indentDate: indent_t0?.raisedFor ?? null, indentQty: indent_t0?.qty || 0, weight: weights.d4, result: (indent_t0?.qty || 0) * weights.d4 };
        
        // D1 contribution is not from a past indent, it will be from the new indent. Initialize it as zero.
        const d1_contribution: ForecastContribution = { indentDate: deliveryDate, indentQty: 0, weight: weights.d1, result: 0 };

        const centerForecast = d2_contribution.result + d3_contribution.result + d4_contribution.result;
        totalForecastT3 += centerForecast;
        
        return {
            centreId: b.centreId, centreName: b.centreName, bonding: b.qty,
            contributions: { d1: d1_contribution, d2: d2_contribution, d3: d3_contribution, d4: d4_contribution },
            totalForecast: centerForecast
        };
    });

    return { forecastBreakdown, totalForecastT3 };
};


const calculateOpenIndentMatrix = (
    indents: NormalizedIndent[],
    purchases: NormalizedPurchase[],
    centerWeights: Map<string, DWeights>,
    bonding: NormalizedBonding[],
    currentDate: Date,
    recommendedIndents: IndentResultRow[],
    deliveryLagDays = 3
): { matrix: OpenIndentMatrixData[], headers: Date[] } => {
    // Window keeps its shape whatever the lag: back one lead time, forward to
    // the delivery day plus the three days cane keeps arriving over.
    const startDate = addDays(currentDate, -deliveryLagDays);
    const endDate = addDays(currentDate, deliveryLagDays + 3);

    const headers: Date[] = [];
    for (let d = new Date(startDate); d <= endDate; d.setUTCDate(d.getUTCDate() + 1)) {
        headers.push(new Date(d));
    }

    // How far the uploaded purchase data actually reaches. Everything after it
    // is unknown, whether or not the calendar has passed it.
    const lastPurchaseDate = purchases.reduce(
        (max, p) => (p.purchaseDate > max ? p.purchaseDate : max),
        addDays(currentDate, -deliveryLagDays - 1)
    );

    const t_plus_3 = addDays(currentDate, deliveryLagDays);
    const recommendedIndentsMap = new Map(recommendedIndents.map(i => [i.centreId, i.indentToRaise]));
    
    const newIndentRow: NormalizedIndent[] = bonding.map(b => ({
        centreId: b.centreId,
        raisedFor: t_plus_3,
        qty: recommendedIndentsMap.get(b.centreId) || 0
    }));

    const openIndentDates = new Set<string>();
    for (let d = new Date(addDays(currentDate, -deliveryLagDays)); d <= t_plus_3; d.setUTCDate(d.getUTCDate() + 1)) {
        openIndentDates.add(d.toISOString());
    }

    // Filter out any existing indents for T+3 that are being replaced by the new calculation.
    const newIndentCenterIds = new Set(newIndentRow.map(i => i.centreId));
    const filteredExistingIndents = indents.filter(i => {
        if (!openIndentDates.has(i.raisedFor.toISOString())) {
            return false; // Not an open indent
        }
        if (isSameDay(i.raisedFor, t_plus_3)) {
            // If it's for T+3, only include it if it's NOT in the new indent list
            return !newIndentCenterIds.has(i.centreId);
        }
        return true; // It's an open indent for a different day
    });
    
    const relevantIndents = [...filteredExistingIndents, ...newIndentRow];
    
    const matrix = bonding.map(center => {
        const centerIndents = relevantIndents.filter(i => i.centreId === center.centreId);
        const weights = centerWeights.get(center.centreId) || {d1:0,d2:0,d3:0,d4:0};

        const data: OpenIndentMatrixRow[] = centerIndents.map(indent => {
            const relevantPurchases = purchases.filter(p => p.centreId === indent.centreId && p.raisedFor && isSameDay(p.raisedFor, indent.raisedFor));
            
            const actualsMap = new Map<string, number>();
            const MS_PER_DAY = 1000 * 3600 * 24;

            for (const p of relevantPurchases) {
                const dayDiff = (p.purchaseDate.getTime() - indent.raisedFor.getTime()) / MS_PER_DAY;
                let bucketDate: Date;
                if (dayDiff <= 0) bucketDate = indent.raisedFor;
                else if (dayDiff === 1) bucketDate = addDays(indent.raisedFor, 1);
                else if (dayDiff === 2) bucketDate = addDays(indent.raisedFor, 2);
                else bucketDate = addDays(indent.raisedFor, 3);

                const bucketISO = bucketDate.toISOString();
                actualsMap.set(bucketISO, (actualsMap.get(bucketISO) || 0) + p.qty);
            }

            const entries: OpenIndentMatrixEntry[] = headers.map(header => {
                // "Actual" means the purchase data actually COVERS that day, not
                // merely that the day is in the past. The uploaded file usually
                // lags the run date by a day or two, and treating those days as
                // past made the app report an actual of zero for them — cane
                // that had in fact arrived, simply not exported yet. A day the
                // data does not reach is still a forecast.
                const isPast = header.getTime() <= lastPurchaseDate.getTime();
                
                let quantity = 0;
                let dWeight: number | undefined;
                let dWeightLabel: 'D1'|'D2'|'D3'|'D4' | undefined;
                let type: 'Actual' | 'Forecast';

                if (isPast) {
                    type = 'Actual';
                    quantity = actualsMap.get(header.toISOString()) || 0;
                } else {
                    type = 'Forecast';
                    const dayDiff = Math.round((header.getTime() - indent.raisedFor.getTime()) / MS_PER_DAY);

                    if (dayDiff === 0) { quantity = indent.qty * weights.d1; dWeight = weights.d1; dWeightLabel = 'D1'; }
                    else if (dayDiff === 1) { quantity = indent.qty * weights.d2; dWeight = weights.d2; dWeightLabel = 'D2'; }
                    else if (dayDiff === 2) { quantity = indent.qty * weights.d3; dWeight = weights.d3; dWeightLabel = 'D3'; }
                    else if (dayDiff === 3) { quantity = indent.qty * weights.d4; dWeight = weights.d4; dWeightLabel = 'D4'; }
                    else { quantity = 0; } // Outside the 4-day forecast window
                }
                
                return { purchaseDate: header, quantity, type, dWeight, dWeightLabel, indentQty: indent.qty };
            });

            return { indentDate: indent.raisedFor, indentQty: indent.qty, entries };
        }).sort((a,b) => a.indentDate.getTime() - b.indentDate.getTime());

        return { centreId: center.centreId, centreName: center.centreName, data };
    });
    
    return { matrix, headers };
};

export const calculateIndentRun = (source: CalculationInputs) => {
    const currentDate = parseDate(source.currentDate);
    if (!currentDate) throw new Error('Set a valid calculation date.');
    currentDate.setUTCHours(0, 0, 0, 0);
    const deliveryDate = addDays(currentDate, source.deliveryLagDays ?? 3);
    const inputs: CalculationInputs = {
        ...source,
        currentDate,
        // The daily files record delivery dates for orders and receipt dates for purchases.
        // With a fixed lead time, orders for the new delivery day were not yet placed.
        indentData: source.indentData.filter(row => {
            const date = parseInputDay(findValue(row, ['Indent Date']));
            return date !== null && date < deliveryDate;
        }),
        purchaseData: source.purchaseData.filter(row => {
            const date = parseInputDay(findValue(row, ['Purchase Date']));
            return date !== null && date < currentDate;
        }),
    };
    return { inputs, results: calculateAtDecisionDate(inputs) };
};

export const calculateRecommendedIndents = (inputs: CalculationInputs): CalculationResults =>
    calculateIndentRun(inputs).results;

const calculateAtDecisionDate = (inputs: CalculationInputs): CalculationResults => {
    const { bondingData, indentData, purchaseData, plantCapacity, totalDailyRequirement, currentDate, centerMapping, standardStockCentre, standardStockGate, availableStockCentre, availableStockGate, plantStartDate: plantStartDateStr, constraints, plannedDailyIndent } = inputs;

    // Operating parameters. Each falls back to the value that was hardcoded
    // here before, so an input that omits them produces identical results.
    const DELIVERY_LAG  = inputs.deliveryLagDays ?? 3;
    const TP_WINDOW_DAYS   = inputs.throughputWindowDays ?? 14;
    const DWEIGHT_FALLBACK = inputs.dweightFallbackThreshold ?? 0.1;
    const GATE_PATTERN     = inputs.gateMatchPattern ?? 'GATE';

    if (!Number.isFinite(plantCapacity) || plantCapacity < 0 || plantCapacity > 100) {
        throw new Error('Plant capacity must be between 0% and 100%.');
    }
    if ([totalDailyRequirement, standardStockCentre, standardStockGate, availableStockCentre, availableStockGate]
        .some(value => !Number.isFinite(value) || value < 0)) {
        throw new Error('Enter valid non-negative requirements and yard stock.');
    }
    const plantStartDate = parseDate(plantStartDateStr);
    if (!plantStartDate) throw new Error('Set a valid season start date before calculating.');
    
    const nBonding = normalizeBonding(bondingData, centerMapping, GATE_PATTERN);
    const nIndents = normalizeIndents(indentData, centerMapping);
    const nPurchases = normalizePurchases(purchaseData, centerMapping);

    const { centerWeights, globalWeights, closedIndentAnalysis, centerDWeights, maturityAnalysisPurchases, fullSeasonAnalysis, seasonDWeights,
            mlLagCentreRecent, mlLagCentreLong, mlLagPlantRecent } = deriveMaturityWeights(nIndents, nPurchases, nBonding, currentDate, plantStartDate, DWEIGHT_FALLBACK);
    
    const { forecastBreakdown, totalForecastT3 } = calculateForecasts(nIndents, centerWeights, currentDate, nBonding, DELIVERY_LAG);

    // --- PHASE 3: Logic Engine for Constraints ---
    const t_plus_3 = addDays(currentDate, DELIVERY_LAG);
    const riskAnalysis: RiskAnalysisItem[] = [];

    // 1. Mill Constraint Logic (Demand Side)
    // If mill is down on T+3 (when D1 cane arrives), reduce requirement.
    const deliveryConstraints = constraints.filter(c => {
        const date = parseDate(c.date);
        return date !== null && isSameDay(date, t_plus_3);
    });
    const millConstraint = deliveryConstraints
        .filter(c => c.type === 'mill' && Number.isFinite(c.impactFactor))
        .sort((a, b) => b.impactFactor - a.impactFactor)[0];
    const millImpact = Math.max(0, Math.min(1, millConstraint?.impactFactor ?? 0));
    const baseRequirement = Math.max(0, totalDailyRequirement * (plantCapacity / 100));
    const effectiveRequirement = baseRequirement * (1 - millImpact);
    const windDownPlan = plannedDailyIndent && Number.isFinite(plannedDailyIndent) && plannedDailyIndent > 0
        ? plannedDailyIndent * (1 - millImpact) : null;
    
    if (effectiveRequirement > 0 && windDownPlan === null) {
        const yardHeadroom = Math.max(0, standardStockGate + standardStockCentre - availableStockGate - availableStockCentre);
        if (totalForecastT3 >= effectiveRequirement + yardHeadroom) {
            throw new Error('Committed deliveries already meet or exceed demand and standard yard headroom. Review the existing orders before calculating.');
        }
    }

    if (millConstraint) {
        riskAnalysis.push({
            date: t_plus_3,
            type: 'mill',
            originalValue: baseRequirement,
            constrainedValue: effectiveRequirement,
            deficit: baseRequirement - effectiveRequirement,
            message: `Mill constraint on ${formatDateGB(t_plus_3)} (${millConstraint.description}) reduced effective requirement by ${(millImpact * 100).toFixed(0)}%.`
        });
    }

    // 2. Field Constraint Logic (Supply Side)
    // If rain is predicted on T+3 (when forecasted cane is arriving), calculate deficit.
    // NOTE: This does NOT auto-adjust the indent calculation as per requirements. It only creates a warning.
    const fieldConstraint = deliveryConstraints.find(c => c.type === 'field');
    
    if (fieldConstraint) {
        const originalForecast = totalForecastT3;
        const reduction = totalForecastT3 * fieldConstraint.impactFactor;
        const constrainedForecast = totalForecastT3 - reduction;
        
        riskAnalysis.push({
            date: t_plus_3,
            type: 'field',
            originalValue: originalForecast,
            constrainedValue: constrainedForecast,
            deficit: reduction,
            message: `Field constraint on ${formatDateGB(t_plus_3)} (${fieldConstraint.description}) is projected to impact arrivals by ~${Math.round(reduction).toLocaleString()} Qtls.`
        });
    }

    // ---------------------------------------------

    // Overrun = total purchases / total indents - 1   (matches Excel: Summary!I20/Summary!H20 - 1)
    // Excel uses B65 = SUM(Purchase!F:F) / SUM(Indent!E:E) - 1:
    // Use all purchases and indents available at the decision cutoff, including open indents.
    // Filtering the denominator to "closed" indents (<= T-4) wrongly inflates the overrun.
    const totalIndentQty = nIndents.reduce((sum, i) => sum + i.qty, 0);
    const totalPurchaseQty = nPurchases.reduce((sum, p) => sum + p.qty, 0);
    const overrunPercentage = totalIndentQty > 0 ? (totalPurchaseQty / totalIndentQty) - 1 : 0;

    const totalBonding = nBonding.reduce((sum, b) => sum + b.qty, 0);
    const totalBondingGate = nBonding.filter(b => b.isGate).reduce((sum, b) => sum + b.qty, 0);
    const totalBondingCentre = nBonding.filter(b => !b.isGate).reduce((sum, b) => sum + b.qty, 0);

    const stockDiffGate = standardStockGate - availableStockGate;
    const stockDiffCentre = standardStockCentre - availableStockCentre;

    const indentCalculationBreakdown: IndentCalculationBreakdownRow[] = nBonding.map(center => {
        const bondingPercentage = center.qty / totalBonding;
        const requirementByBonding = effectiveRequirement * bondingPercentage;
        
        let stockAdjustment = 0;
        if (center.isGate && totalBondingGate > 0) {
            stockAdjustment = stockDiffGate * (center.qty / totalBondingGate);
        } else if (!center.isGate && totalBondingCentre > 0) {
            stockAdjustment = stockDiffCentre * (center.qty / totalBondingCentre);
        }

        const adjustedRequirement = requirementByBonding + stockAdjustment;
        const forecastT3 = forecastBreakdown.find(f => f.centreId === center.centreId)?.totalForecast || 0;
        const netRequirement = Math.max(0, adjustedRequirement - forecastT3);
        const targetArrival = effectiveRequirement > 0 && overrunPercentage > -1
            ? netRequirement / (1 + overrunPercentage) : 0;
        const d1Weight = centerWeights.get(center.centreId)?.d1 || 0;
        const finalIndent = d1Weight > 0 ? targetArrival / d1Weight : 0;
        
        return {
            centreId: center.centreId, centreName: center.centreName, effectiveRequirement, bonding: center.qty, totalBonding,
            bondingPercentage, requirementByBonding, stockAdjustment, adjustedRequirement, forecastT3,
            netRequirement, overrunPercentage, targetArrival, d1Weight, finalIndent
        };
    });

    // ── Excel-EXACT column (computed on UNMAPPED centres) ────────────────────
    // The real Excel workbook treats every centre separately — its "mapping" sheet is
    // only a D-weight fallback, never data aggregation. Because Excel clamps each
    // centre's gap at zero BEFORE summing, computing on merged (mapped) data gives a
    // different number than Excel. So the Excel column is computed here on raw,
    // unmapped centres and cluster rows display the SUM of Excel's per-centre values.
    // Excel's stock split is also mirrored exactly: the gate stock difference goes
    // wholly to centre code 1 (Bonding!G2); ALL other rows — including named sub-gates
    // like "GATE (AIRA)" — share the centre stock difference (Bonding!G3+).
    const EMPTY_MAPPING: { [key: string]: string } = {};
    const nBondingRaw = normalizeBonding(bondingData, EMPTY_MAPPING, GATE_PATTERN);
    const nIndentsRaw = normalizeIndents(indentData, EMPTY_MAPPING);
    const nPurchasesRaw = normalizePurchases(purchaseData, EMPTY_MAPPING);
    const rawWeights = deriveMaturityWeights(nIndentsRaw, nPurchasesRaw, nBondingRaw, currentDate, plantStartDate, DWEIGHT_FALLBACK).centerWeights;
    const rawForecasts = calculateForecasts(nIndentsRaw, rawWeights, currentDate, nBondingRaw, DELIVERY_LAG).forecastBreakdown;
    const totalBondingRaw = nBondingRaw.reduce((s, b) => s + b.qty, 0);
    const totalBondingCentreRaw = nBondingRaw.filter(b => b.centreId !== '1').reduce((s, b) => s + b.qty, 0);
    const excelByDisplay = new Map<string, number>();
    for (const c of nBondingRaw) {
        const reqB = totalBondingRaw > 0 ? effectiveRequirement * (c.qty / totalBondingRaw) : 0;
        const stockAdj = c.centreId === '1'
            ? stockDiffGate
            : (totalBondingCentreRaw > 0 ? stockDiffCentre * (c.qty / totalBondingCentreRaw) : 0);
        const forecast = rawForecasts.find(f => f.centreId === c.centreId)?.totalForecast || 0;
        const net = Math.max(0, reqB + stockAdj - forecast);
        const d1 = rawWeights.get(c.centreId)?.d1 || 0;
        const excelIndent = d1 > 0 && effectiveRequirement > 0 && overrunPercentage > -1
            ? net / (1 + overrunPercentage) / d1 : 0;
        const displayId = centerMapping[c.centreId] || c.centreId;
        excelByDisplay.set(displayId, (excelByDisplay.get(displayId) || 0) + excelIndent);
    }

    // ── ML layer ─────────────────────────────────────────────────────────────
    // dWeightIndent  = Excel-exact value from the block above.
    // indentToRaise  = ML-corrected recommendation, differing in two backtested ways:
    //   1. Requirement allocated by each centre's ACTUAL 14-day throughput share
    //      (bonding share under-allocates GATE by ~40%; backtest: centre-wise error
    //      58.5% → 23.7%, GATE −46% → −1%). Falls back to bonding share for centres
    //      with no recent throughput.
    //   2. Global (1 + overrun) replaced by per-centre ML-predicted maturity
    //      (backtest: maturity error 0.164 → 0.101, better at 106/111 centres).
    //          mlIndent = max(0, mlRequirement − forecast) / mlMaturity / D1
    // Seasonal bands are fetched for DISPLAY only.
    const weekOfSeason = getWeekOfSeason(currentDate, plantStartDate);
    const { phase } = getPhase(weekOfSeason);
    const isGateMap = new Map(nBonding.map(b => [b.centreId, b.isGate]));

    // ML requirement allocation: last-14-day actual throughput share
    const tpLo = addDays(currentDate, -TP_WINDOW_DAYS).getTime();
    const tpHi = addDays(currentDate, -1).getTime();
    const tpByCentre = new Map<string, number>();
    let tpTotal = 0;
    for (const p of nPurchases) {
        const t = p.purchaseDate.getTime();
        if (t >= tpLo && t <= tpHi && p.centreId) {
            tpByCentre.set(p.centreId, (tpByCentre.get(p.centreId) || 0) + p.qty);
            tpTotal += p.qty;
        }
    }
    // An explicit wind-down plan uses the latest known centre split when available.
    const latestKnownIndent = new Map<string, number>();
    let latestKnownTotal = 0;
    for (let daysBefore = 1; windDownPlan && daysBefore <= 3; daysBefore++) {
        const target = addDays(t_plus_3, -daysBefore);
        for (const i of nIndents) {
            if (isGateMap.has(i.centreId) && isSameDay(i.raisedFor, target)) {
                latestKnownIndent.set(i.centreId, (latestKnownIndent.get(i.centreId) || 0) + i.qty);
                latestKnownTotal += i.qty;
            }
        }
        if (latestKnownTotal > 0) break;
    }
    const mlShare = new Map<string, number>();
    {
        const raw = new Map<string, number>();
        for (const b of nBonding) {
            const tp = tpByCentre.get(b.centreId);
            raw.set(b.centreId, (tp && tpTotal > 0) ? tp / tpTotal : (totalBonding > 0 ? b.qty / totalBonding : 0));
        }
        const sum = Array.from(raw.values()).reduce((s, v) => s + v, 0);
        for (const [k, v] of raw) mlShare.set(k, sum > 0 ? v / sum : 0);
    }

    // Refuse rather than guess. With no recent orders the regression fell back
    // to its training medians (about 111% delivered) and on 17 November 2026
    // that under-ordered by 28,000 qtl without any warning.
    const recentFrom = addDays(currentDate, -21).getTime();
    if (effectiveRequirement > 0 && windDownPlan === null && !nIndents.some(i =>
        isGateMap.has(i.centreId) && i.raisedFor.getTime() >= recentFrom && i.raisedFor < currentDate)) {
        throw new Error('The indent file has no orders for the last three weeks, so there is nothing to learn the arrival rate from. Check that the latest indent file is uploaded and that its dates read correctly.');
    }
    const useNowcast = inputs.maturityMethod === 'nowcast';
    const nowcast = useNowcast && effectiveRequirement > 0
        ? nowcastRates(
            nIndents.filter(i => isGateMap.has(i.centreId)),
            nPurchases.filter(p => isGateMap.has(p.centreId)),
            currentDate, id => isGateMap.get(id) === true, plantStartDate,
        )
        : null;
    const legacyCoverage = { gate: { total: 0, matched: 0 }, centre: { total: 0, matched: 0 } };
    if (!useNowcast && effectiveRequirement > 0) {
        for (const order of closedIndentAnalysis) {
            const isGate = isGateMap.get(order.centreId);
            if (isGate === undefined) continue;
            const group = legacyCoverage[isGate ? 'gate' : 'centre'];
            group.total += order.indentQty;
            if (order.totalPurchases > 0) group.matched += order.indentQty;
        }
    }

    const tableData: IndentResultRow[] = indentCalculationBreakdown.map(row => {
        // Excel-exact value: computed per RAW centre (no mapping) and summed for cluster
        // rows — matches what the Excel sheet actually shows for these centres.
        const dWeightIndent = excelByDisplay.get(row.centreId) ?? row.finalIndent;

        // ML layer: per-centre expected maturity for the T+3 delivery
        const model = blendedMaturity({
            deliveryDate: t_plus_3,
            plantStartDate,
            isGate: isGateMap.get(row.centreId) || false,
            bonding: row.bonding,
            lagCentreRecent: mlLagCentreRecent.get(row.centreId) ?? null,
            lagCentreLong: mlLagCentreLong.get(row.centreId) ?? null,
            lagPlantRecent: mlLagPlantRecent,
        });
        const groupKey = isGateMap.get(row.centreId) ? 'gate' : 'centre';
        const groupRate = nowcast?.[groupKey] ?? null;
        const estimatedMaturity = nowcast
            ? (nowcast.byCentre.get(row.centreId) ?? groupRate ?? model.maturity)
            : model.maturity;
        // ML recommendation: GROSS steady-state policy (matches how the mill orders).
        // Order = centre's requirement / predicted delivery-rate, every day. If farmers
        // deliver 85% of orders, order 1/0.85 = 118% of the need — "indent more than we
        // crush". No pipeline subtraction: the daily gross order IS the policy.
        // Backtest (4 seasons, LOSO): peak-season daily error 8-16% (Excel 16-108%),
        // centre-wise error 17% overall vs Excel 56.5%, GATE within ±10%.
        const throughputShare = mlShare.get(row.centreId) ?? 0;
        const mlRequirement = effectiveRequirement > 0
            ? effectiveRequirement * throughputShare + row.stockAdjustment : 0;
        const plannedShare = latestKnownTotal > 0
            ? (latestKnownIndent.get(row.centreId) ?? 0) / latestKnownTotal : throughputShare;
        const mlIndent = effectiveRequirement === 0 ? 0
            : windDownPlan !== null ? windDownPlan * plannedShare
            : Math.max(0, mlRequirement) / estimatedMaturity;

        const legacy = legacyCoverage[groupKey];
        const coverage = nowcast?.matchCoverage[groupKey] ?? (legacy.total > 0 ? legacy.matched / legacy.total : 0);
        const supported = coverage >= NOWCAST.minMatchCoverage;
        const rateAtFloor = !!nowcast && estimatedMaturity <= NOWCAST.min;
        // An approved manual plan can proceed with its fixed volume. The
        // automatic policy may only use an estimate supported by the files.
        if (mlIndent > 0 && windDownPlan === null) {
            const group = groupKey === 'gate' ? 'mill gate' : 'purchase centres';
            if (!supported) {
                const percent = Math.floor(coverage * 100);
                throw new Error(`Receipts match only ${percent}% of the recent order volume used for the ${group}. At least ${NOWCAST.minMatchCoverage * 100}% is needed. Check the indent dates, centre codes and purchase file before calculating.`);
            }
            if (rateAtFloor) {
                throw new Error(`The estimated delivery rate for ${row.centreName} reached the ${NOWCAST.min * 100}% lower limit. Check the files and confirm the delivery disruption with the plant team before calculating.`);
            }
        }

        const band = getBandResult(row.centreName, mlIndent, currentDate, plantStartDate);
        const bandStatus = band
            ? (mlIndent < band.lo ? 'below' : mlIndent > band.hi ? 'above' : 'within') as 'within' | 'above' | 'below'
            : undefined;

        return {
            centreId: row.centreId,
            centreName: row.centreName,
            isGate: isGateMap.get(row.centreId) || false,
            bonding: row.bonding,
            adjusted: row.adjustedRequirement,
            forecastT3: row.forecastT3,
            dWeightIndent,                  // Excel-exact value (shown alongside)
            indentToRaise: mlIndent,        // ML-corrected recommendation
            mlMaturity: supported && !rateAtFloor ? estimatedMaturity : undefined,
            mlPrediction: supported && !rateAtFloor ? model.mlPrediction : undefined,
            mlAdjusted: mlRequirement,      // throughput-allocated requirement used by the ML path
            bandLow: band?.lo,
            bandMid: band?.mid,
            bandHigh: band?.hi,
            bandStatus,
            phase: band?.phase,
            weekOfSeason: band?.weekOfSeason,
            correctionApplied: false,
        };
    });

    const gateOrder = tableData.filter(row => row.isGate).reduce((sum, row) => sum + row.indentToRaise, 0);
    const centreOrder = tableData.filter(row => !row.isGate).reduce((sum, row) => sum + row.indentToRaise, 0);
    const totalOrder = gateOrder + centreOrder;
    const approved = inputs.operatingLimits;
    const limitChecks = [
        [totalOrder, approved?.maxDailyIndent, 'mill-wide indent'],
        [gateOrder, approved?.maxGateIndent, 'gate indent'],
        [centreOrder, approved?.maxCentreIndent, 'purchase-centre indent'],
        [Math.max(0, availableStockGate + availableStockCentre + totalForecastT3
            + tableData.reduce((sum, row) => sum + row.indentToRaise * (row.mlMaturity ?? 0), 0)
            - effectiveRequirement), approved?.maxYardStock, 'projected yard stock'],
    ] as const;
    for (const [amount, limit, label] of limitChecks) {
        if (limit && amount > limit && totalOrder > 0) {
            throw new Error(`The ${label} is ${Math.round(amount).toLocaleString('en-IN')} qtl, above the approved ${limit.toLocaleString('en-IN')} qtl limit. Review the plan before placing an order.`);
        }
    }
    if (!approved?.maxDailyIndent && windDownPlan === null && effectiveRequirement > 0
        && totalOrder > 2 * tableData.reduce((sum, row) => sum + Math.max(0, row.mlAdjusted ?? row.adjusted), 0)) {
        throw new Error('The recommendation exceeds twice the stock-adjusted requirement. Check the delivery rates and confirm the mill’s operating limit.');
    }

    if (effectiveRequirement > 0 && windDownPlan === null) {
        // A date present in the file can still be a partial export. Compare
        // yesterday with the recent received volume for each delivery group.
        const gateIds = new Set(nBonding.filter(row => row.isGate).map(row => row.centreId));
        const periods = new Map<string, number[]>();
        for (const receipt of nPurchases) {
            const age = Math.round((currentDate.getTime() - receipt.purchaseDate.getTime()) / 86400000);
            if (age < 1 || age > 8 || !receipt.centreId) continue;
            const group = gateIds.has(receipt.centreId) ? 'mill gate' : 'purchase centres';
            const volumes = periods.get(group) ?? Array<number>(8).fill(0);
            volumes[age - 1] += receipt.qty;
            periods.set(group, volumes);
        }
        for (const [group, volumes] of periods) {
            const recent = volumes.slice(1).filter(v => v > 0).sort((a, b) => a - b);
            if (recent.length >= 4 && volumes[0] < recent[Math.floor(recent.length / 2)] * 0.25) {
                throw new Error(`Yesterday’s receipts for the ${group} are unusually low. Verify the complete purchase export or confirm a delivery disruption with the plant before placing the order.`);
            }
        }
    }

    const overallBand = getOverallBand(weekOfSeason, phase as BandPhase);
    const overallAdjustmentFactor = 1.0; // no scaling — matches Excel
    
    const { matrix, headers } = calculateOpenIndentMatrix(nIndents, nPurchases, centerWeights, nBonding, currentDate, tableData, DELIVERY_LAG);

    return {
        maturityMethod: useNowcast ? 'nowcast' : 'model',
        windDownTarget: effectiveRequirement > 0 ? windDownPlan ?? undefined : undefined,
        dWeights: globalWeights,
        overrunPercentage,
        effectiveRequirement,
        totalForecastT3,
        tableData,
        closedIndentAnalysis,
        centerDWeights,
        forecastBreakdown,
        maturityAnalysisPurchases,
        openIndentMatrix: matrix,
        openIndentMatrixHeaders: headers,
        indentCalculationBreakdown,
        fullSeasonAnalysis,
        seasonDWeights,
        riskAnalysis,
        overallBandLo: overallBand?.lo,
        overallBandMid: overallBand?.mid,
        overallBandHigh: overallBand?.hi,
        overallAdjustmentFactor,
    };
};
