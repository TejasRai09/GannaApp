import React from 'react';
import type { DeliveryFigures, DeliveryHistoryDay } from '../../src/domain/scorecardHistory';
import { formatDateGB } from '../services/dateUtils';
import type { XlsxColumn } from '../services/xlsxWriter';
import { InfoTip } from './InfoTip';

export const DELIVERY_COLUMNS: XlsxColumn[] = [
    { header: 'Date', kind: 'text', width: 14 },
    { header: 'Requirement', kind: 'int' },
    { header: 'Plant Indent', kind: 'int' },
    { header: 'Model Indent', kind: 'int' },
    { header: 'Receipt', kind: 'int' },
    { header: 'Model Receipt (Expected)', kind: 'int', width: 24 },
    { header: 'Plant Error %', kind: 'pct' },
    { header: 'Model Error %', kind: 'pct' },
    { header: 'Predominant', kind: 'text', width: 14 },
];

export const deliveryPercent = (miss: number | null, requirement: number | null) =>
    miss !== null && requirement !== null && requirement > 0 ? miss / requirement : null;

export const winnerLabel = (winner: DeliveryFigures['winner']) =>
    winner === 'app' ? 'Model Indent' : winner === 'plant' ? 'Plant Indent' : winner === 'tie' ? 'Level' : null;

export const deliverySheetRow = (row: DeliveryFigures) => [
    row.deliveryDate, row.requirement, row.ordered, row.appOrdered, row.arrived, row.appArrived,
    deliveryPercent(row.plantMiss, row.requirement), deliveryPercent(row.appMiss, row.requirement), winnerLabel(row.winner),
];

export const DeliveryHead: React.FC<{ skipDate?: boolean }> = ({ skipDate = false }) => <>
    {DELIVERY_COLUMNS.slice(skipDate ? 1 : 0).map(({ header }) => (
        <th key={header} scope="col" className={`px-3 py-2.5 whitespace-nowrap font-semibold bg-slate-50 ${header === 'Date' ? 'text-left' : 'text-right'}`}>
            {header}
            {header === 'Model Receipt (Expected)' && <> <InfoTip title={header}>
                <p>On comparable days, model indent multiplied by the actual arrival rate at each included centre. On other days, a saved or recalculated forecast is shown when available.</p>
            </InfoTip></>}
        </th>
    ))}
</>;

const quantity = (value: number | null) => value === null ? '—' : value.toLocaleString('en-IN', { maximumFractionDigits: 0 });

const ErrorCell: React.FC<{ value: number | null; shade: string }> = ({ value, shade }) => (
    <td className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${shade} ${value === null || value === 0 ? 'text-slate-500' : value < 0 ? 'text-red-700' : 'text-amber-700'}`}>
        {value === null ? '—' : `${value > 0 ? '+' : ''}${(100 * value).toFixed(1)}%`}
    </td>
);

export const DeliveryCells: React.FC<{ row: DeliveryFigures }> = ({ row }) => <>
    {[row.requirement, row.ordered, row.appOrdered, row.arrived, row.appArrived].map((value, index) => (
        <td key={DELIVERY_COLUMNS[index + 1].header} className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${index === 0 ? 'font-semibold' : ''}`}>
            {quantity(value)}
        </td>
    ))}
    <ErrorCell value={deliveryPercent(row.plantMiss, row.requirement)} shade="bg-emerald-50/50" />
    <ErrorCell value={deliveryPercent(row.appMiss, row.requirement)} shade="bg-indigo-50/50" />
    <td className={`px-3 py-2.5 text-right whitespace-nowrap text-xs ${row.winner === 'app' ? 'font-semibold text-indigo-700' : row.winner === 'plant' ? 'font-semibold text-emerald-700' : 'text-slate-500'}`}>
        {winnerLabel(row.winner) ?? '—'}
    </td>
</>;

const dayStatus = (row: DeliveryHistoryDay) => {
    if (row.coveragePct !== null && row.coveragePct < 100) return `${Math.floor(row.coveragePct)}% of requirement compared`;
    return row.winner === null ? 'Comparison unavailable' : null;
};

export const DeliveryHistoryTable: React.FC<{ rows: DeliveryHistoryDay[]; label: string }> = ({ rows, label }) => (
    <div className="dashboard-table-scroll max-h-[460px]" tabIndex={0} role="region" aria-label={label}>
        <table className="dashboard-table w-full text-sm text-slate-800">
            <thead className="sticky top-0 z-10 text-xs text-slate-600">
                <tr><DeliveryHead /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
                {rows.map(row => (
                    <tr key={row.deliveryDate}>
                        <th scope="row" className="px-3 py-2.5 text-left whitespace-nowrap">
                            <div className="font-semibold">{formatDateGB(row.deliveryDate)}</div>
                            {dayStatus(row) && <div className="mt-0.5 text-xs font-normal text-slate-500">{dayStatus(row)}</div>}
                        </th>
                        <DeliveryCells row={row} />
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

export const OpenDeliveryList: React.FC<{ rows: DeliveryHistoryDay[] }> = ({ rows }) => {
    if (rows.length === 0) return null;
    return (
        <details className="dashboard-inset mt-4 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-slate-700">
                {rows.length} open {rows.length === 1 ? 'delivery' : 'deliveries'}
            </summary>
            <div className="dashboard-table-scroll mt-3" tabIndex={0} role="region" aria-label="Open deliveries">
                <table className="dashboard-table w-full text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-600">
                        <tr>
                            <th scope="col" className="px-3 py-2.5 text-left">Date</th>
                            <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">Plant Indent</th>
                            <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">Model Indent</th>
                            <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">Receipt so far</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {rows.map(row => (
                            <tr key={row.deliveryDate}>
                                <th scope="row" className="px-3 py-2.5 text-left whitespace-nowrap font-semibold">{formatDateGB(row.deliveryDate)}</th>
                                <td className="px-3 py-2.5 text-right tabular-nums">{quantity(row.ordered)}</td>
                                <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{row.appOrdered === null ? 'Pending run' : quantity(row.appOrdered)}</td>
                                <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{row.arrived === null ? 'Awaiting receipts' : quantity(row.arrived)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </details>
    );
};
