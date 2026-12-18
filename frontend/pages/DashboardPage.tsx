import React, { useState } from 'react';
import type { Page, DataType } from '../App';
import type { StoredData, Bonding, CalculationRun, YardBalanceRow } from '../types';
import { Info, Calculator, Database, FlaskConical } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { can } from '../services/permissions';
import { DashboardSummary } from '../components/DashboardSummary';
import { Model2View } from '../components/Model2View';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { Header } from '../components/common/Header';
import { DataManagerModal } from '../components/DataManagerModal';
import { DataGridModal } from '../components/DataGridModal';
import { ManualAppendModal } from '../components/ManualAppendModal';
import './dashboard.css';

interface DashboardProps {
    onNavigate: (page: Page) => void;
    onLogout: () => void;
    onGoToCalculator: () => void;
    bondingData: StoredData<Bonding> | null;
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    infoMessage: string | null;
    errorMessage?: string | null;
    orgSeasonStartDate?: string | null;
    latestRun?: CalculationRun;
    /** Saved runs, for the temporary Model 2 trial screen. */
    runs?: CalculationRun[];
    onViewRun: (id: string) => void;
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

export const DashboardPage: React.FC<DashboardProps> = (props) => {
    const {
        onNavigate, onLogout, onGoToCalculator,
        bondingData, indentData, purchaseData, yardBalanceData, infoMessage,
        centerMapping, handleFileUpdate, handleMappingFileUpload, handleDeleteData,
        openDataGridModal, openManualAppendModal,
        dataGridModal, manualAppendModal, closeDataGridModal, closeManualAppendModal,
        handleGridSave, handleManualAppend,
        handleYardBalanceFileUpload, handleDeleteYardBalance,
    } = props;

    const [isDataModalOpen, setIsDataModalOpen] = useState(false);
    // TEMPORARY: Model 2 trial screen.
    const [showModel2, setShowModel2] = useState(false);

    // Only offer what this role can do, so no button ends in a refusal.
    const { currentUser } = useAuth();
    const canCalculate = can.calculate(currentUser?.role);
    const canManageData = can.manageData(currentUser?.role);

    const onFileReplace = (type: DataType, file: File) => {
        if (type === 'bonding') handleFileUpdate('bonding', props.setBondingData, file);
        if (type === 'indent') handleFileUpdate('indent', props.setIndentData, file);
        if (type === 'purchase') handleFileUpdate('purchase', props.setPurchaseData, file);
    };

    const reportNav = (
        <>
            {canCalculate && (
                <button type="button" onClick={onGoToCalculator}>
                    <Calculator aria-hidden="true" /> Calculator
                </button>
            )}
            {canManageData && (
                <button type="button" onClick={() => setIsDataModalOpen(true)}>
                    <Database aria-hidden="true" /> Manage data
                </button>
            )}
            <button type="button" aria-pressed={showModel2} onClick={() => setShowModel2(v => !v)}>
                <FlaskConical aria-hidden="true" /> Model 2
            </button>
        </>
    );

    return (
        <div className="dashboard-page min-h-screen flex flex-col">
            <Header pageTitle="Dashboard" onNavigate={onNavigate} onLogout={onLogout} dashboard reportNav={reportNav} />

            <main className="dashboard-frame dashboard-main flex-grow space-y-5">
                {props.errorMessage && !isDataModalOpen && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">{props.errorMessage}</div>
                )}
                {infoMessage && (
                    <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-sm" role="status">
                        <Info size={16} aria-hidden="true" />
                        <span>{infoMessage}</span>
                    </div>
                )}

                {showModel2 ? (
                    <ErrorBoundary section="Model 2">
                        <Model2View
                            indentData={indentData}
                            purchaseData={purchaseData}
                            yardBalanceData={yardBalanceData}
                            runs={props.runs ?? []}
                            seasonStart={props.orgSeasonStartDate ?? null}
                            onClose={() => setShowModel2(false)}
                        />
                    </ErrorBoundary>
                ) : <ErrorBoundary section="Dashboard">
                    <DashboardSummary
                        indentData={indentData}
                        purchaseData={purchaseData}
                        yardBalanceData={yardBalanceData}
                        seasonStart={props.orgSeasonStartDate ?? null}
                        latestRun={props.latestRun}
                        onViewRun={props.onViewRun}
                        onOpenScorecard={() => onNavigate('variance')}
                    />
                </ErrorBoundary>}
            </main>

            {canManageData && (
                <>
                    <DataManagerModal
                        error={props.errorMessage}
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
