import React from 'react';
import { LogOut, HelpCircle, LayoutGrid, Users, Settings, Info, UserX, Building2, BarChart3, ScrollText, Sprout, ChartColumn, History, Power } from 'lucide-react';
import { can, ROLE_LABEL } from '../../services/permissions';
import type { Page } from '../../App';
import { useAuth } from '../../context/AuthContext';

interface HeaderProps {
    pageTitle: string;
    onNavigate: (page: Page) => void;
    onLogout: () => void;
    showSettings?: boolean;
    showLogic?: boolean;
    onOpenSettings?: () => void;
    onOpenLogic?: () => void;
    dashboard?: boolean;
    /** Extra report buttons placed before Scorecard and History in the dashboard header. */
    reportNav?: React.ReactNode;
}

export const Header: React.FC<HeaderProps> = ({ pageTitle, onNavigate, onLogout, showSettings, showLogic, onOpenSettings, onOpenLogic, dashboard = false, reportNav }) => {
    const { currentUser, impersonator, stopImpersonating, currentOrganization } = useAuth();
    // Driven by the shared permission table rather than a role string compared
    // by hand, so a new role cannot quietly lose or gain a button here.
    const role = currentUser?.role;
    const isSuperAdmin = role === 'superadmin';
    const showTeam = can.manageUsers(role);
    const showBranding = can.editBranding(role);
    const showAudit = can.viewAudit(role);
    const displayName = currentUser?.name || currentUser?.email || '';
    const orgName = currentOrganization?.name;

    if (dashboard) return (
        <header className="dashboard-header sticky top-0 z-40">
            {impersonator && (
                <div className="bg-yellow-400 text-yellow-900 px-4 py-1 text-sm font-semibold flex items-center justify-center gap-4">
                    <div className="flex items-center gap-2">
                        <UserX size={16} />
                        You are impersonating <span className="font-bold">{currentUser?.name}</span>.
                    </div>
                    <button onClick={stopImpersonating} className="px-2 py-0.5 bg-yellow-900/80 text-white text-xs rounded-md hover:bg-yellow-900">
                        Return to Superadmin
                    </button>
                </div>
            )}
            <div className="dashboard-frame dashboard-toolbar">
                <a className="dashboard-brand" href="#" aria-label="Dashboard"
                    onClick={(e) => { e.preventDefault(); onNavigate('dashboard'); }}>
                    <img className="poddar" src="/logo-poddar.png" alt="Poddar — Saroj Poddar Group" width={200} height={65} />
                    <span className="brand-rule" aria-hidden="true" />
                    <img className="zuari" src="/logo-zuari.png" alt="Zuari Industries" width={225} height={70} />
                </a>
                <nav className="report-nav" aria-label="Reports">
                    {reportNav}
                    {!isSuperAdmin && <>
                        <button type="button" onClick={() => onNavigate('variance')}><ChartColumn aria-hidden="true" /> Scorecard</button>
                        <button type="button" onClick={() => onNavigate('history')}><History aria-hidden="true" /> History</button>
                    </>}
                </nav>
                {displayName && (
                    <div className="dashboard-identity" data-initial={displayName.trim().charAt(0).toUpperCase()}>
                        <span className="text-sm font-semibold text-slate-800" title={displayName}>{displayName}</span>
                        {role && <span className="dashboard-role">{ROLE_LABEL[role]}</span>}
                    </div>
                )}
                <div className="dashboard-header-controls">
                    {showTeam && <button type="button" onClick={() => onNavigate('team')}><Users aria-hidden="true" /> Team</button>}
                    {showAudit && <button type="button" onClick={() => onNavigate('audit')} aria-label="Activity Log"><ScrollText aria-hidden="true" /></button>}
                    {showBranding && <button type="button" onClick={() => onNavigate('branding')} aria-label="Branding Settings"><Building2 aria-hidden="true" /></button>}
                    {!isSuperAdmin && <button type="button" onClick={() => onNavigate('help')} aria-label="Help & Glossary"><HelpCircle aria-hidden="true" /> Help</button>}
                    <button type="button" className="sign-out" onClick={onLogout}><Power aria-hidden="true" /> Sign out</button>
                </div>
            </div>
        </header>
    );

    return (
        <header className={dashboard ? 'dashboard-header sticky top-0 z-40' : 'bg-white shadow-sm sticky top-0 z-40'}>
            {impersonator && (
                <div className="bg-yellow-400 text-yellow-900 px-4 py-1 text-sm font-semibold flex items-center justify-center gap-4">
                    <div className="flex items-center gap-2">
                        <UserX size={16} />
                        You are impersonating <span className="font-bold">{currentUser?.name}</span>.
                    </div>
                    <button onClick={stopImpersonating} className="px-2 py-0.5 bg-yellow-900/80 text-white text-xs rounded-md hover:bg-yellow-900">
                        Return to Superadmin
                    </button>
                </div>
            )}
            <div className={dashboard ? 'dashboard-frame dashboard-toolbar' : 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex justify-between items-center'}>
                {dashboard ? (
                    <div className="dashboard-brand">
                        {currentOrganization?.customLogoBase64 ? (
                            <img src={currentOrganization.customLogoBase64} alt="" className="h-9 max-w-[5rem] object-contain" />
                        ) : (
                            <span className="dashboard-brand-icon"><Sprout size={21} aria-hidden="true" /></span>
                        )}
                        <div className="min-w-0">
                            <div className="dashboard-brand-name">Ganna Indent</div>
                            {orgName && <div className="dashboard-brand-org truncate" title={orgName}>{orgName}</div>}
                        </div>
                    </div>
                ) : <>
                <div className="flex-1 flex justify-start items-center gap-4">
                    {currentOrganization?.customLogoBase64 ? (
                        <img src={currentOrganization.customLogoBase64} alt={`${currentOrganization.name} Logo`} className="h-12 object-contain" />
                    ) : (
                        <img 
                            src="https://www.zuariindustries.in/assets/web/img/logo/adventz.png" 
                            alt="Adventz Logo" 
                            className="h-10 object-contain"
                            referrerPolicy="no-referrer"
                        />
                    )}
                    {!isSuperAdmin && (
                         <button onClick={() => onNavigate('dashboard')} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Back to Dashboard">
                            <LayoutGrid size={20} />
                        </button>
                    )}
                </div>
                
                <div className="flex-1 text-center">
                    <h1 
                        className="text-3xl font-extrabold text-[#003580] leading-tight tracking-tighter"
                        title="Ganna Allocation & Normalized Needs Analyzer"
                    >
                        GANNA INDENT
                    </h1>
                    <p className="text-sm font-medium text-slate-500">{pageTitle}</p>
                </div>
                </>}

                <div className={dashboard ? 'dashboard-header-controls' : 'flex-1 flex justify-end items-center gap-2 sm:gap-4'}>
                    {displayName && (
                        <div className={dashboard ? 'dashboard-identity' : 'hidden sm:flex flex-col items-end leading-tight text-right'}>
                            {!dashboard && <span className="text-sm text-slate-500">Hi,</span>}
                            <span className="text-sm font-semibold text-slate-800" title={displayName}>{displayName}</span>
                            <span className="flex items-center gap-1.5 text-xs text-slate-500">
                                {role && (
                                    <span className={dashboard ? 'dashboard-role' : 'px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold text-[10px] uppercase tracking-wide'}>
                                        {ROLE_LABEL[role]}
                                    </span>
                                )}
                                {!dashboard && orgName && <span title={orgName}>{orgName}</span>}
                            </span>
                        </div>
                    )}
                    {showTeam && (
                        <button onClick={() => onNavigate('team')} className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-700 font-semibold text-sm rounded-lg hover:bg-slate-200 transition-colors" aria-label="Manage Team">
                            <Users size={16} /> Team
                        </button>
                    )}
                    {showAudit && (
                        <button onClick={() => onNavigate('audit')} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Activity Log"><ScrollText size={20} /></button>
                    )}
                    {showBranding && (
                        <button onClick={() => onNavigate('branding')} className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-700 font-semibold text-sm rounded-lg hover:bg-slate-200 transition-colors" aria-label="Branding Settings">
                            <Building2 size={16} /> Branding
                        </button>
                    )}
                    {showLogic && <button onClick={onOpenLogic} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Show calculation logic"><Info size={20} /></button>}
                    {!dashboard && !isSuperAdmin && <button onClick={() => onNavigate('variance')} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Variance & Scorecard"><BarChart3 size={20} /></button>}
                    {!isSuperAdmin && <button onClick={() => onNavigate('help')} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Help & Glossary"><HelpCircle size={20} /></button>}
                    {showSettings && <button onClick={onOpenSettings} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Open settings"><Settings size={20} /></button>}
                    <button onClick={onLogout} className="p-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors" aria-label="Logout"><LogOut size={20} /></button>
                    {!dashboard && !currentOrganization?.customLogoBase64 && (
                        <div className="hidden lg:block opacity-90">
                            <img 
                                src="https://www.zuariindustries.in/assets/web/img/logo/zuari_logo.png" 
                                alt="Zuari Industries" 
                                className="h-8 object-contain"
                                referrerPolicy="no-referrer"
                            />
                        </div>
                    )}
                </div>
            </div>
        </header>
    );
};
