import type { CalculationResults } from '../types';

/**
 * The steps behind each centre's Model Recommended indent, read back from a
 * calculation's results so the explanation screens show exactly the number in
 * the results table (tableData.indentToRaise).
 *
 * The Model (calculationService, "ML layer"):
 *   requirement share = effective requirement × centre's share of the last 14 days' receipts
 *   model requirement = requirement share + yard stock adjustment
 *   indent            = max(0, model requirement) ÷ expected delivery rate
 * In wind-down: indent = approved wind-down total × centre's share of the latest indents.
 */
export interface ModelStepRow {
    centreId: string;
    centreName: string;
    isGate: boolean;
    effectiveRequirement: number;
    /** Bonding share: the Excel method's allocation, shown for reference only. */
    bondingShare: number;
    /** Share of the last 14 days' receipts (bonding share when a centre had none). */
    receiptShare: number;
    requirementShare: number;
    stockAdjustment: number;
    modelRequirement: number;
    /** Expected share of the indent that will be delivered; null when there was nothing to order. */
    rate: number | null;
    /** Model Recommended indent: the same number as the results table. */
    indent: number;
    /** Excel Model column, for reference. */
    excelIndent: number;
    /** Wind-down only: this centre's share of the latest indents. */
    windDownShare: number | null;
}

export const modelSteps = (results: CalculationResults): ModelStepRow[] => {
    const breakdown = new Map(results.indentCalculationBreakdown.map(row => [row.centreId, row]));
    const E = results.effectiveRequirement;
    const windDown = results.windDownTarget;
    return results.tableData.map(row => {
        const b = breakdown.get(row.centreId);
        const stockAdjustment = b?.stockAdjustment ?? 0;
        const modelRequirement = row.mlAdjusted ?? row.adjusted;
        const requirementShare = modelRequirement - stockAdjustment;
        const need = Math.max(0, modelRequirement);
        const rate = row.mlMaturity ?? (need > 0 && row.indentToRaise > 0 ? need / row.indentToRaise : null);
        return {
            centreId: row.centreId,
            centreName: row.centreName,
            isGate: row.isGate ?? false,
            effectiveRequirement: E,
            bondingShare: b?.bondingPercentage ?? 0,
            receiptShare: E > 0 ? requirementShare / E : 0,
            requirementShare,
            stockAdjustment,
            modelRequirement,
            rate,
            indent: row.indentToRaise,
            excelIndent: row.dWeightIndent,
            windDownShare: windDown && windDown > 0 ? row.indentToRaise / windDown : null,
        };
    });
};
