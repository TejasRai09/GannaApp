import React, { useState } from 'react';
import type { Page, DataType } from '../App';
import type { CalculationRun, StoredData, Bonding, YardBalanceRow } from '../types';
import { Info, Calculator, History, Database, BarChart3 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { can } from '../services/permissions';
import { DashboardSummary } from '../components/DashboardSummary';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { Header } from '../components/common/Header';
import { DataManagerModal } from '../components/DataManagerModal';
import { DataGridModal } from '../components/DataGridModal';
import { ManualAppendModal } from '../components/ManualAppendModal';

interface DashboardProps {
    onNavigate: (page: Page) => void;
    onLogout: () => void;
    onGoToCalculator: () => void;
    onViewHistoryItem: (id: string) => void;
    onClearAllData: () => void;
    bondingData: StoredData<Bonding> | null;
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    calculationHistory: CalculationRun[];
    infoMessage: string | null;
    seasonTotalDays: number;
    orgSeasonStartDate?: string | null;
    deliveryLagDays?: number;
    seasonalCrushingCapacity: number;
    centerMapping: { [key: string]: string };
    handleFileUpdate: (key: DataType, setter: (data: StoredData<any> | null) => void, file: File) => void;
    handleMappingFileUpload: (file: File) => void;
    handleDeleteData: (type: 'bonding' | 'indent' | 'purchase' | 'mapping') => void;
    setBondingData: (data: StoredData<Bonding> | null) => void;
    setIndentData: (data: StoredData<any> | null) => void;
    setPurchaseData: (data: StoredData<any> | null) => void;
    openDataGridModal: (dataType: DataType) => void;
    openManualAppendModal: (dataType: 'indent' | 'purchase') => void;
    dataGridModal: { isOpen: boolean; data: any[] | null; title: string; dataType: DataType | null };
    manualAppendModal: { isOpen: boolean; dataType: 'indent' | 'purchase' | null };
    closeDataGridModal: () => void;
    closeManualAppendModal: () => void;
    handleGridSave: (updatedData: any[], dataType: DataType) => void;
    handleManualAppend: (newRecords: any[], dataType: 'indent' | 'purchase') => void;
    handleYardBalanceFileUpload: (file: File) => void;
    handleDeleteYardBalance: () => void;
}

const btn = 'inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors';
const btnPlain = `${btn} bg-white text-slate-700 border border-slate-300 hover:bg-slate-50`;
const btnMain = `${btn} bg-[#003580] text-white hover:bg-[#002a66]`;

export const DashboardPage: React.FC<DashboardProps> = (props) => {
    const {
        onNavigate, onLogout, onGoToCalculator, onViewHistoryItem,
        bondingData, indentData, purchaseData, yardBalanceData, calculationHistory, infoMessage,
        centerMapping, handleFileUpdate, handleMappingFileUpload, handleDeleteData,
        openDataGridModal, openManualAppendModal,
        dataGridModal, manualAppendModal, closeDataGridModal, closeManualAppendModal,
        handleGridSave, handleManualAppend,
        handleYardBalanceFileUpload, handleDeleteYardBalance,
    } = props;

    const [isDataModalOpen, setIsDataModalOpen] = useState(false);

    // Only offer what this role can do, so no button ends in a refusal.
    const { currentUser } = useAuth();
    const canCalculate = can.calculate(currentUser?.role);
    const canManageData = can.manageData(currentUser?.role);

    const onFileReplace = (type: DataType, file: File) => {
        if (type === 'bonding') handleFileUpdate('bonding', props.setBondingData, file);
        if (type === 'indent') handleFileUpdate('indent', props.setIndentData, file);
        if (type === 'purchase') handleFileUpdate('purchase', props.setPurchaseData, file);
    };

    const actions = (
        <>
            {canCalculate && (
                <button onClick={onGoToCalculator} className={btnMain}>
                    <Calculator size={16} aria-hidden="true" /> Calculator
                </button>
            )}
            {canManageData && (
                <button onClick={() => setIsDataModalOpen(true)} className={btnPlain}>
                    <Database size={16} aria-hidden="true" /> Manage data
                </button>
            )}
            <button onClick={() => onNavigate('variance')} className={btnPlain}>
                <BarChart3 size={16} aria-hidden="true" /> Scorecard
            </button>
            <button onClick={() => onNavigate('history')} className={btnPlain}>
                <History size={16} aria-hidden="true" /> History
            </button>
        </>
    );

    return (
        <div className="min-h-screen bg-slate-100 text-slate-800 flex flex-col">
            <Header pageTitle="Dashboard" onNavigate={onNavigate} onLogout={onLogout} />

            <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full flex-grow space-y-6">
                {infoMessage && (
                    <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-sm" role="status">
                        <Info size={16} aria-hidden="true" />
                        <span>{infoMessage}</span>
                    </div>
                )}

                <ErrorBoundary section="Dashboard">
                    <DashboardSummary
                        calculationHistory={calculationHistory}
                        bondingData={bondingData}
                        indentData={indentData}
                        purchaseData={purchaseData}
                        yardBalanceData={yardBalanceData}
                        seasonStart={props.orgSeasonStartDate ?? null}
                        seasonDays={props.seasonTotalDays}
                        deliveryLagDays={props.deliveryLagDays}
                        canCalculate={canCalculate}
                        actions={actions}
                        onViewRun={onViewHistoryItem}
                        onOpenScorecard={() => onNavigate('variance')}
                        onGoToCalculator={onGoToCalculator}
                    />
                </ErrorBoundary>
            </main>

            {canManageData && (
                <>
                    <DataManagerModal
                        isOpen={isDataModalOpen}
                        onClose={() => setIsDataModalOpen(false)}
                        bondingData={bondingData}
                        indentData={indentData}
                        purchaseData={purchaseData}
                        yardBalanceData={yardBalanceData}
                        centerMapping={centerMapping}
                        onFileReplace={onFileReplace}
                        onMappingReplace={handleMappingFileUpload}
                        onDeleteData={handleDeleteData}
                        onEdit={(type) => openDataGridModal(type as DataType)}
                        onAppend={(type) => openManualAppendModal(type as 'indent' | 'purchase')}
                        onYardBalanceReplace={handleYardBalanceFileUpload}
                        onDeleteYardBalance={handleDeleteYardBalance}
                    />
                    <DataGridModal
                        isOpen={dataGridModal.isOpen}
                        onClose={closeDataGridModal}
                        title={dataGridModal.title}
                        data={dataGridModal.data}
                        onSave={(updatedData) => handleGridSave(updatedData, dataGridModal.dataType!)}
                    />
                    <ManualAppendModal
                        isOpen={manualAppendModal.isOpen}
                        onClose={closeManualAppendModal}
                        dataType={manualAppendModal.dataType}
                        onSave={handleManualAppend}
                    />
                </>
            )}
        </div>
    );
};
