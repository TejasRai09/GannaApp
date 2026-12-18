import React from 'react';
import type { CompleteDeliveryDay, DeliveryFigures } from '../../src/domain/scorecardHistory';
import { formatDateGB } from '../services/dateUtils';
import type { XlsxColumn } from '../services/xlsxWriter';
import { InfoTip } from './InfoTip';

export const DELIVERY_COLUMNS: XlsxColumn[] = [
    { header: 'Date', kind: 'text', width: 14 },
    { header: 'Required', kind: 'int' },
    { header: 'Plant Indent', kind: 'int' },
    { header: 'Model Indent', kind: 'int' },
    { header: 'Receipt', kind: 'int' },
    { header: 'Expt. Receipt (Model)', kind: 'int', width: 24 },
    { header: 'Plant Error %', kind: 'pct' },
    { header: 'Model Error %', kind: 'pct' },
    { header: 'Predominant', kind: 'text', width: 14 },
];

export const deliveryPercent = (miss: number | null, requirement: number | null) =>
    miss !== null && requirement !== null && requirement > 0 ? miss / requirement : null;

export const formatDeliveryPercent = (value: number | null) =>
    value === null ? '—' : Math.abs(value) < 0.0005 ? '0.0%' : `${value > 0 ? '+' : ''}${(100 * value).toFixed(1)}%`;

export const receiptVarianceFormula = (receipt: number, requirement: number) => {
    const qtl = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    return `(${qtl(receipt)} − ${qtl(requirement)}) ÷ ${qtl(requirement)} × 100 = ${formatDeliveryPercent(deliveryPercent(receipt - requirement, requirement))}`;
};

export const winnerLabel = (winner: DeliveryFigures['winner']) =>
    winner === 'app' ? 'Model Indent' : winner === 'plant' ? 'Plant Indent' : winner === 'tie' ? 'Level' : null;

export const deliverySheetRow = (row: DeliveryFigures) => [
    row.deliveryDate, row.requirement, row.ordered, row.appOrdered, row.arrived, row.appArrived,
    deliveryPercent(row.plantMiss, row.requirement), deliveryPercent(row.appMiss, row.requirement), winnerLabel(row.winner),
];

const ErrorTip: React.FC<{ model: boolean; example?: DeliveryFigures }> = ({ model, example }) => {
    const receiptName = model ? 'Expt. Receipt (Model)' : 'Receipt';
    const receipt = example ? (model ? example.appArrived : example.arrived) : null;
    return (
        <InfoTip title={model ? 'Model Error %' : 'Plant Error %'}>
            <p>How far {model ? 'the receipt the model indent would have brought' : 'the cane actually received'} was from the cane required that day.</p>
            <p className="mt-2 font-semibold">({receiptName} − Required) ÷ Required × 100</p>
            {example && receipt !== null && example.requirement ? (
                <p className="mt-2">Example, {formatDateGB(example.deliveryDate)}: {receiptVarianceFormula(receipt, example.requirement)}</p>
            ) : null}
            <p className="mt-2">Plus (+) means more cane came than required; minus (−) means less. Closer to 0% is better.</p>
            <p className="mt-2">Predominant shows whichever of Plant and Model was closer to 0% that day.</p>
        </InfoTip>
    );
};

export const DeliveryHead: React.FC<{ skipDate?: boolean; example?: DeliveryFigures }> = ({ skipDate = false, example }) => <>
    {DELIVERY_COLUMNS.slice(skipDate ? 1 : 0).map(({ header }) => (
        <th key={header} scope="col" className={`px-3 py-2.5 whitespace-nowrap font-semibold bg-slate-50 ${header === 'Date' ? 'text-left' : 'text-right'}`}>
            {header}
            {header === 'Expt. Receipt (Model)' && <> <InfoTip title={header}>
                <p>Uses the model indent and observed arrival rates where available. Other receipts use the recorded weight.</p>
            </InfoTip></>}
            {header === 'Plant Error %' && <> <ErrorTip model={false} example={example} /></>}
            {header === 'Model Error %' && <> <ErrorTip model example={example} /></>}
        </th>
    ))}
</>;

const quantity = (value: number | null) => value === null ? '—' : value.toLocaleString('en-IN', { maximumFractionDigits: 0 });

const ErrorCell: React.FC<{ value: number | null; shade: string; calculation?: string }> = ({ value, shade, calculation }) => (
    <td title={calculation} className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${shade} ${value === null || value === 0 ? 'text-slate-500' : value < 0 ? 'text-red-700' : 'text-amber-700'}`}>
        {formatDeliveryPercent(value)}
    </td>
);

export const DeliveryCells: React.FC<{ row: DeliveryFigures; showCalculations?: boolean }> = ({ row, showCalculations }) => <>
    {[row.requirement, row.ordered, row.appOrdered, row.arrived, row.appArrived].map((value, index) => (
        <td key={DELIVERY_COLUMNS[index + 1].header} className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${index === 0 ? 'font-semibold' : ''}`}>
            {quantity(value)}
        </td>
    ))}
    <ErrorCell value={deliveryPercent(row.plantMiss, row.requirement)} shade="bg-emerald-50/50"
        calculation={showCalculations && row.arrived !== null && row.requirement ? receiptVarianceFormula(row.arrived, row.requirement) : undefined} />
    <ErrorCell value={deliveryPercent(row.appMiss, row.requirement)} shade="bg-indigo-50/50"
        calculation={showCalculations && row.appArrived !== null && row.requirement ? receiptVarianceFormula(row.appArrived, row.requirement) : undefined} />
    <td className={`px-3 py-2.5 text-right whitespace-nowrap text-xs ${row.winner === 'app' ? 'font-semibold text-indigo-700' : row.winner === 'plant' ? 'font-semibold text-emerald-700' : 'text-slate-500'}`}>
        {row.winner === 'app' || row.winner === 'plant'
            ? <span className={`delivery-result ${row.winner === 'app' ? 'model' : 'plant'}`}>{winnerLabel(row.winner)}</span>
            : winnerLabel(row.winner) ?? '—'}
    </td>
</>;

export const DeliveryHistoryTable: React.FC<{
    rows: CompleteDeliveryDay[]; label: string; dateLabel?: (iso: string) => string; showCalculations?: boolean;
}> = ({ rows, label, dateLabel = formatDateGB, showCalculations }) => (
    <div className="dashboard-table-scroll max-h-[460px]" tabIndex={0} role="region" aria-label={label}>
        <table className="delivery-ledger dashboard-table w-full text-sm text-slate-800">
            <thead className="sticky top-0 z-10 text-xs text-slate-600">
                <tr><DeliveryHead example={rows[0]} /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
                {rows.map(row => (
                    <tr key={row.deliveryDate}>
                        <th scope="row" className="px-3 py-2.5 text-left whitespace-nowrap">
                            {dateLabel(row.deliveryDate)}
                        </th>
                        <DeliveryCells row={row} showCalculations={showCalculations} />
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);
