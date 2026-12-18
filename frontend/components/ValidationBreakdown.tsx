
import React, { useMemo } from 'react';
import type { CalculationResults } from '../types';
import { modelSteps } from '../services/modelSteps';

const formatNumber = (num: number, dec = 0) => num.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const formatPercent = (num: number) => `${(num * 100).toFixed(2)}%`;

// Logic Audit: every step behind the Model Recommended column, per centre.
// The Final Indent column and its total are the results table's numbers.
export const ValidationBreakdown: React.FC<{ results: CalculationResults }> = ({ results }) => {
    const data = useMemo(() => modelSteps(results), [results]);
    const windDown = results.windDownTarget !== undefined && results.windDownTarget > 0;

    const totals = useMemo(() => data.reduce((acc, row) => {
        acc.bondingShare += row.bondingShare;
        acc.receiptShare += row.receiptShare;
        acc.requirementShare += row.requirementShare;
        acc.stockAdjustment += row.stockAdjustment;
        acc.modelRequirement += row.modelRequirement;
        acc.indent += row.indent;
        acc.excelIndent += row.excelIndent;
        return acc;
    }, { bondingShare: 0, receiptShare: 0, requirementShare: 0, stockAdjustment: 0, modelRequirement: 0, indent: 0, excelIndent: 0 }), [data]);

    const head = 'px-3 py-2 font-semibold text-right bg-slate-50';
    const cell = 'px-3 py-2 text-right font-mono';
    const foot = 'px-3 py-2 text-right bg-slate-200';

    return (
        <div className="space-y-3">
            <p className="text-sm text-slate-600">
                {windDown
                    ? <>Wind-down: each centre's indent = approved wind-down total ({formatNumber(results.windDownTarget ?? 0)}) × its share of the latest indents.</>
                    : <>Final Indent = (Effective Requirement × Receipt Share + Stock Adj.) ÷ Delivery Rate. It is the Model Recommended number in the results table.</>}
            </p>
            <div className="overflow-auto max-h-[600px] border rounded-lg custom-scrollbar">
                <table className="min-w-full w-max text-sm text-left text-slate-500">
                    <thead className="text-xs text-slate-700 uppercase bg-slate-100 sticky top-0 z-30">
                        <tr>
                            <th rowSpan={2} scope="col" className="px-4 py-3 sticky left-0 top-0 bg-slate-100 z-40 border-r font-semibold">Center</th>
                            <th colSpan={3} scope="colgroup" className="px-4 py-2 text-center border-b bg-slate-100">Step 1: Share of Requirement</th>
                            <th colSpan={2} scope="colgroup" className="px-4 py-2 text-center border-b border-l bg-slate-100">Step 2: Yard Stock</th>
                            <th colSpan={1} scope="colgroup" className="px-4 py-2 text-center border-b border-l bg-slate-100">Step 3</th>
                            <th colSpan={1} scope="colgroup" className="px-4 py-2 text-center border-b border-l bg-slate-100 text-slate-400">Reference</th>
                            <th rowSpan={2} scope="col" className="px-4 py-3 border-l font-semibold bg-[#e6f0ff] text-[#001f4c] z-30 sticky right-0 shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.1)]">Final Indent</th>
                        </tr>
                        <tr className="bg-slate-50">
                            <th scope="col" className={head} title="Bonding share is shown for reference; the Model splits by recent receipts">Bonding (%)</th>
                            <th scope="col" className={head} title="Share of all cane received in the last 14 days (bonding share if the centre had none)">Receipt Share (14 d)</th>
                            <th scope="col" className={head}>Req. Share</th>
                            <th scope="col" className={`${head} border-l`}>Stock Adj.</th>
                            <th scope="col" className={head}>Model Req.</th>
                            <th scope="col" className={`${head} border-l`} title="Expected share of the indent that will be delivered">Delivery Rate</th>
                            <th scope="col" className={`${head} border-l text-slate-400`} title="Excel Model column (old D1 method), for comparison only">Excel Model</th>
                        </tr>
                    </thead>
                    <tbody className="bg-white">
                        {data.map((row) => (
                            <tr key={row.centreId} className="border-b hover:bg-slate-50 last:border-b-0">
                                <th scope="row" className="px-4 py-2 font-medium text-slate-800 whitespace-nowrap sticky left-0 bg-white hover:bg-slate-50 z-20 border-r">{row.centreName}</th>
                                <td className={`${cell} text-slate-400`}>{formatPercent(row.bondingShare)}</td>
                                <td className={cell}>{formatPercent(row.receiptShare)}</td>
                                <td className={cell}>{formatNumber(row.requirementShare)}</td>
                                <td className={`${cell} border-l`}>{formatNumber(row.stockAdjustment)}</td>
                                <td className={cell}>{formatNumber(row.modelRequirement)}</td>
                                <td className={`${cell} border-l`}>{row.rate !== null ? formatPercent(row.rate) : '—'}</td>
                                <td className={`${cell} border-l text-slate-400`}>{formatNumber(row.excelIndent, 2)}</td>
                                <td className="px-4 py-2 text-right font-mono font-bold text-lg text-[#003580] bg-[#e6f0ff] border-l sticky right-0 z-10 shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.1)]">{formatNumber(row.indent, 2)}</td>
                            </tr>
                        ))}
                    </tbody>
                    <tfoot className="font-bold text-slate-800 bg-slate-200 sticky bottom-0 z-30">
                        <tr>
                            <td className="px-4 py-3 text-left sticky left-0 bg-slate-200 z-30 border-r">TOTALS</td>
                            <td className={foot}>{formatPercent(totals.bondingShare)}</td>
                            <td className={foot}>{formatPercent(totals.receiptShare)}</td>
                            <td className={foot}>{formatNumber(totals.requirementShare)}</td>
                            <td className={`${foot} border-l`}>{formatNumber(totals.stockAdjustment)}</td>
                            <td className={foot}>{formatNumber(totals.modelRequirement)}</td>
                            <td className={`${foot} border-l`}></td>
                            <td className={`${foot} border-l text-slate-500`}>{formatNumber(totals.excelIndent, 2)}</td>
                            <td className="px-4 py-3 text-right bg-[#e6f0ff] text-[#001f4c] text-lg border-l sticky right-0 z-30 shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.1)]">{formatNumber(totals.indent, 2)}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        </div>
    );
};
