import React, { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/common/ErrorBoundary.js';
import { BranchAModuleSlot } from './components/projects/BranchAModuleSlot.js';
import { ProjectWorkspaceShell } from './components/projects/ProjectWorkspaceShell.js';
import { GadProjectDetailPage } from './pages/GadProjectDetailPage.js';
import { GadProjectSetupPage } from './pages/GadProjectSetupPage.js';
import { GadWorkspacesPage } from './pages/GadWorkspacesPage.js';
import { KtocTdsProjectDetailPage } from './pages/KtocTdsProjectDetailPage.js';
import { KtocTdsWorkspacesPage } from './pages/KtocTdsWorkspacesPage.js';
import { DwgProjectDetailPage } from './pages/dwg/DwgProjectDetailPage.js';
import { DwgProjectSetupPage } from './pages/dwg/DwgProjectSetupPage.js';
import { DwgWorkspacesPage } from './pages/dwg/DwgWorkspacesPage.js';
import { CreateProjectPage } from './pages/projects/CreateProjectPage.js';
import { ElevatorSpecsPage } from './pages/projects/ElevatorSpecsPage.js';
import { ProjectDashboardPage } from './pages/projects/ProjectDashboardPage.js';
import { ProjectElevatorsPage } from './pages/projects/ProjectElevatorsPage.js';
import { ProjectGadWorkspaceView } from './pages/projects/ProjectGadWorkspaceView.js';
import { ProjectsHomePage } from './pages/projects/ProjectsHomePage.js';
import { getProjectDashboard } from './services/projectApi.js';
import type { DwgProjectStep } from './types/dwg.js';
import type { GadProjectStep } from './types/gad.js';
import type { ProjectDashboardResponse, ProjectNavSection } from './types/project.js';

const VALID_STEPS = new Set<GadProjectStep>([
  'setup',
  'upload',
  'roster',
  'mapping',
  'processing',
  'results',
]);

const DWG_VALID_STEPS = new Set<DwgProjectStep>([
  'setup',
  'upload',
  'roster',
  'mapping',
  'processing',
  'results',
]);

type AppRouteState =
  | { view: 'PROJECTS_HOME' }
  | { view: 'PROJECT_NEW' }
  | { view: 'PROJECT_DASHBOARD'; projectId: string }
  | { view: 'PROJECT_ELEVATORS'; projectId: string }
  | { view: 'PROJECT_ELEVATOR_SPECS'; projectId: string; elevatorId: string }
  | { view: 'PROJECT_GAD'; projectId: string; step: GadProjectStep | null; search: string }
  | { view: 'PROJECT_KTOC_TDS'; projectId: string }
  | { view: 'GAD_HUB' }
  | { view: 'GAD_NEW_PROJECT' }
  | { view: 'GAD_PROJECT_STEP'; projectId: string; step: GadProjectStep | null; search: string }
  | { view: 'DWG_HUB' }
  | { view: 'DWG_NEW_PROJECT' }
  | { view: 'DWG_PROJECT_STEP'; projectId: string; step: DwgProjectStep | null; search: string }
  | { view: 'KTOC_TDS_HUB' }
  | { view: 'KTOC_TDS_PROJECT'; projectId: string };

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resolveRouteFromLocation(pathname: string, search: string): AppRouteState {
  const cleaned = pathname.replace(/\/+$/, '') || '/';

  if (cleaned === '/projects/new') return { view: 'PROJECT_NEW' };

  const elevSpecsMatch = cleaned.match(/^\/projects\/([^/]+)\/elevators\/([^/]+)$/);
  if (elevSpecsMatch?.[1] && elevSpecsMatch?.[2]) {
    return {
      view: 'PROJECT_ELEVATOR_SPECS',
      projectId: safeDecode(elevSpecsMatch[1]),
      elevatorId: safeDecode(elevSpecsMatch[2]),
    };
  }

  const elevListMatch = cleaned.match(/^\/projects\/([^/]+)\/elevators$/);
  if (elevListMatch?.[1]) {
    return { view: 'PROJECT_ELEVATORS', projectId: safeDecode(elevListMatch[1]) };
  }

  const projGadStepMatch = cleaned.match(/^\/projects\/([^/]+)\/gad\/([^/]+)$/);
  if (projGadStepMatch?.[1] && projGadStepMatch?.[2]) {
    const rawStep = safeDecode(projGadStepMatch[2]) as GadProjectStep;
    return {
      view: 'PROJECT_GAD',
      projectId: safeDecode(projGadStepMatch[1]),
      step: VALID_STEPS.has(rawStep) ? rawStep : null,
      search,
    };
  }

  const projGadMatch = cleaned.match(/^\/projects\/([^/]+)\/gad$/);
  if (projGadMatch?.[1]) {
    return { view: 'PROJECT_GAD', projectId: safeDecode(projGadMatch[1]), step: null, search };
  }

  const projKtocMatch = cleaned.match(/^\/projects\/([^/]+)\/ktoc-tds$/);
  if (projKtocMatch?.[1]) {
    return { view: 'PROJECT_KTOC_TDS', projectId: safeDecode(projKtocMatch[1]) };
  }

  const projDashMatch = cleaned.match(/^\/projects\/([^/]+)$/);
  if (projDashMatch?.[1]) {
    return { view: 'PROJECT_DASHBOARD', projectId: safeDecode(projDashMatch[1]) };
  }

  // Legacy standalone routes preserved untouched
  if (cleaned === '/gads/new') return { view: 'GAD_NEW_PROJECT' };
  const gadStepMatch = cleaned.match(/^\/gads\/projects\/([^/]+)\/([^/]+)$/);
  if (gadStepMatch?.[1] && gadStepMatch?.[2]) {
    const rawStep = safeDecode(gadStepMatch[2]) as GadProjectStep;
    return {
      view: 'GAD_PROJECT_STEP',
      projectId: safeDecode(gadStepMatch[1]),
      step: VALID_STEPS.has(rawStep) ? rawStep : null,
      search,
    };
  }
  const gadProjectMatch = cleaned.match(/^\/gads\/projects\/([^/]+)$/);
  if (gadProjectMatch?.[1]) {
    return { view: 'GAD_PROJECT_STEP', projectId: safeDecode(gadProjectMatch[1]), step: null, search };
  }
  if (cleaned === '/gads' || cleaned.startsWith('/gads/')) return { view: 'GAD_HUB' };

  if (cleaned === '/dwg-gads/new') return { view: 'DWG_NEW_PROJECT' };
  const dwgStepMatch = cleaned.match(/^\/dwg-gads\/projects\/([^/]+)\/([^/]+)$/);
  if (dwgStepMatch?.[1] && dwgStepMatch?.[2]) {
    const rawStep = safeDecode(dwgStepMatch[2]) as DwgProjectStep;
    return {
      view: 'DWG_PROJECT_STEP',
      projectId: safeDecode(dwgStepMatch[1]),
      step: DWG_VALID_STEPS.has(rawStep) ? rawStep : null,
      search,
    };
  }
  const dwgProjectMatch = cleaned.match(/^\/dwg-gads\/projects\/([^/]+)$/);
  if (dwgProjectMatch?.[1]) {
    return { view: 'DWG_PROJECT_STEP', projectId: safeDecode(dwgProjectMatch[1]), step: null, search };
  }
  if (cleaned === '/dwg-gads' || cleaned.startsWith('/dwg-gads/')) return { view: 'DWG_HUB' };

  const ktocProjectMatch = cleaned.match(/^\/ktoc-tds\/projects\/([^/]+)$/);
  if (ktocProjectMatch?.[1]) {
    return { view: 'KTOC_TDS_PROJECT', projectId: safeDecode(ktocProjectMatch[1]) };
  }
  if (cleaned === '/ktoc-tds' || cleaned.startsWith('/ktoc-tds/')) return { view: 'KTOC_TDS_HUB' };

  return { view: 'PROJECTS_HOME' };
}

function buildPathFromRoute(route: AppRouteState): string {
  switch (route.view) {
    case 'PROJECT_NEW':
      return '/projects/new';
    case 'PROJECT_DASHBOARD':
      return `/projects/${encodeURIComponent(route.projectId)}`;
    case 'PROJECT_ELEVATORS':
      return `/projects/${encodeURIComponent(route.projectId)}/elevators`;
    case 'PROJECT_ELEVATOR_SPECS':
      return `/projects/${encodeURIComponent(route.projectId)}/elevators/${encodeURIComponent(route.elevatorId)}`;
    case 'PROJECT_GAD':
      return route.step
        ? `/projects/${encodeURIComponent(route.projectId)}/gad/${route.step}${route.search || ''}`
        : `/projects/${encodeURIComponent(route.projectId)}/gad${route.search || ''}`;
    case 'PROJECT_KTOC_TDS':
      return `/projects/${encodeURIComponent(route.projectId)}/ktoc-tds`;
    case 'GAD_HUB':
      return '/gads';
    case 'GAD_NEW_PROJECT':
      return '/gads/new';
    case 'GAD_PROJECT_STEP':
      return route.step
        ? `/gads/projects/${encodeURIComponent(route.projectId)}/${route.step}${route.search || ''}`
        : `/gads/projects/${encodeURIComponent(route.projectId)}${route.search || ''}`;
    case 'DWG_HUB':
      return '/dwg-gads';
    case 'DWG_NEW_PROJECT':
      return '/dwg-gads/new';
    case 'DWG_PROJECT_STEP':
      return route.step
        ? `/dwg-gads/projects/${encodeURIComponent(route.projectId)}/${route.step}${route.search || ''}`
        : `/dwg-gads/projects/${encodeURIComponent(route.projectId)}${route.search || ''}`;
    case 'KTOC_TDS_HUB':
      return '/ktoc-tds';
    case 'KTOC_TDS_PROJECT':
      return `/ktoc-tds/projects/${encodeURIComponent(route.projectId)}`;
    default:
      return '/';
  }
}

export const App: React.FC = () => (
  <ErrorBoundary>
    <AppRouter />
  </ErrorBoundary>
);

const ProjectRouteContainer: React.FC<{
  projectId: string;
  activeNav: ProjectNavSection;
  route: Extract<
    AppRouteState,
    | { view: 'PROJECT_DASHBOARD' }
    | { view: 'PROJECT_ELEVATORS' }
    | { view: 'PROJECT_ELEVATOR_SPECS' }
    | { view: 'PROJECT_GAD' }
    | { view: 'PROJECT_KTOC_TDS' }
  >;
  navigateTo: (next: AppRouteState, replace?: boolean) => void;
}> = ({ projectId, activeNav, route, navigateTo }) => {
  const [dashboard, setDashboard] = useState<ProjectDashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const hasDashboardRef = React.useRef(false);
  hasDashboardRef.current = Boolean(dashboard);

  const loadDashboard = useCallback(async () => {
    setError(null);
    setRefreshError(null);
    try {
      const data = await getProjectDashboard(projectId);
      setDashboard(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not load project workspace.';
      if (hasDashboardRef.current) {
        setRefreshError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setIsLoading(false);
    }
  }, [projectId]);

  const [isWorkspaceBusy, setIsWorkspaceBusy] = useState(false);

  useEffect(() => {
    setIsLoading(true);
    setIsWorkspaceBusy(false);
    void loadDashboard();
  }, [loadDashboard]);

  const handleNav = (section: ProjectNavSection) => {
    if (section === 'dashboard') navigateTo({ view: 'PROJECT_DASHBOARD', projectId });
    else if (section === 'elevators') navigateTo({ view: 'PROJECT_ELEVATORS', projectId });
    else if (section === 'gad') navigateTo({ view: 'PROJECT_GAD', projectId, step: null, search: '' });
    else navigateTo({ view: 'PROJECT_KTOC_TDS', projectId });
  };

  if (isLoading && !dashboard) {
    return (
      <div style={{ padding: '48px 28px', textAlign: 'center', fontFamily: 'sans-serif', color: '#475569' }}>
        Loading project workspace...
      </div>
    );
  }

  if (error || !dashboard) {
    return (
      <div style={{ padding: '48px 28px', textAlign: 'center', fontFamily: 'sans-serif' }}>
        <p style={{ color: '#991B1B', fontWeight: 700 }}>{error ?? 'Project not found.'}</p>
        <button
          type="button"
          onClick={() => navigateTo({ view: 'PROJECTS_HOME' })}
          style={{ padding: '8px 16px', backgroundColor: '#00509E', color: '#FFF', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
        >
          Back to Projects
        </button>
      </div>
    );
  }

  return (
    <ProjectWorkspaceShell
      project={dashboard.project}
      activeNav={activeNav}
      elevatorCount={dashboard.elevators.length}
      orderFormSummary={dashboard.orderFormSummary}
      isBusy={isWorkspaceBusy}
      onNavigateSection={handleNav}
      onBackToProjects={() => navigateTo({ view: 'PROJECTS_HOME' })}
    >
      {refreshError && (
        <div
          role="alert"
          style={{
            margin: '12px 24px 0',
            padding: '10px 14px',
            borderRadius: '8px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#991B1B',
            fontSize: '12.5px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <span>Could not refresh workspace summary: {refreshError}</span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              style={{ border: '1px solid #DC2626', background: '#FFFFFF', color: '#991B1B', borderRadius: '5px', padding: '3px 10px', cursor: 'pointer', fontWeight: 600 }}
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setRefreshError(null)}
              style={{ border: 'none', background: 'transparent', color: '#991B1B', cursor: 'pointer', fontWeight: 700 }}
              aria-label="Dismiss refresh error"
            >
              ×
            </button>
          </div>
        </div>
      )}
      {route.view === 'PROJECT_DASHBOARD' && (
        <ProjectDashboardPage
          dashboard={dashboard}
          onOpenGad={() => handleNav('gad')}
          onOpenKtocTds={() => handleNav('ktoc-tds')}
          onOpenElevators={() => handleNav('elevators')}
          onSelectElevator={(elevatorId) =>
            navigateTo({ view: 'PROJECT_ELEVATOR_SPECS', projectId, elevatorId })
          }
        />
      )}

      {route.view === 'PROJECT_ELEVATORS' && (
        <ProjectElevatorsPage
          elevators={dashboard.elevators}
          onSelectElevator={(elevatorId) =>
            navigateTo({ view: 'PROJECT_ELEVATOR_SPECS', projectId, elevatorId })
          }
          onOpenGad={() => handleNav('gad')}
        />
      )}

      {route.view === 'PROJECT_ELEVATOR_SPECS' && (
        <ElevatorSpecsPage
          projectId={projectId}
          elevatorId={route.elevatorId}
          onBackToElevators={() => handleNav('elevators')}
          onSwitchElevator={(nextId) =>
            navigateTo({ view: 'PROJECT_ELEVATOR_SPECS', projectId, elevatorId: nextId })
          }
          onOpenGad={() => handleNav('gad')}
          onOpenKtocTds={() => handleNav('ktoc-tds')}
        />
      )}

      {route.view === 'PROJECT_GAD' && (
        <ProjectGadWorkspaceView
          projectId={projectId}
          origin={dashboard.project.origin}
          step={route.step}
          search={route.search}
          onNavigateStep={(nextStep, opts) =>
            navigateTo(
              { view: 'PROJECT_GAD', projectId, step: nextStep, search: opts?.search ?? '' },
              Boolean(opts?.replace)
            )
          }
          onBackToProjects={() => navigateTo({ view: 'PROJECTS_HOME' })}
          onProjectMutated={() => void loadDashboard()}
          onBusyChange={setIsWorkspaceBusy}
        />
      )}

      {route.view === 'PROJECT_KTOC_TDS' && (
        <BranchAModuleSlot
          projectId={projectId}
          project={dashboard.project}
          orderFormSummary={dashboard.orderFormSummary}
          elevatorCount={dashboard.elevators.length}
          onOrderFormUpdated={() => void loadDashboard()}
          onOpenDashboard={() => handleNav('dashboard')}
          onOpenGad={() => handleNav('gad')}
        />
      )}
    </ProjectWorkspaceShell>
  );
};

const AppRouter: React.FC = () => {
  const [routeState, setRouteState] = useState<AppRouteState>(() =>
    resolveRouteFromLocation(window.location.pathname, window.location.search)
  );

  useEffect(() => {
    const handlePopState = () => {
      setRouteState(resolveRouteFromLocation(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigateTo = useCallback((nextRoute: AppRouteState, replace = false) => {
    const targetPath = buildPathFromRoute(nextRoute);
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (currentFull !== targetPath) {
      if (replace) window.history.replaceState({}, '', targetPath);
      else window.history.pushState({}, '', targetPath);
    }
    setRouteState(nextRoute);
  }, []);

  if (routeState.view === 'PROJECTS_HOME') {
    return (
      <ProjectsHomePage
        onNewProject={() => navigateTo({ view: 'PROJECT_NEW' })}
        onOpenProject={(projectId) => navigateTo({ view: 'PROJECT_DASHBOARD', projectId })}
        onOpenLegacyPdfHub={() => navigateTo({ view: 'GAD_HUB' })}
        onOpenLegacyDwgHub={() => navigateTo({ view: 'DWG_HUB' })}
      />
    );
  }

  if (routeState.view === 'PROJECT_NEW') {
    return (
      <CreateProjectPage
        onCancel={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onCreated={(created) =>
          navigateTo({ view: 'PROJECT_DASHBOARD', projectId: created.projectId })
        }
      />
    );
  }

  if (
    routeState.view === 'PROJECT_DASHBOARD' ||
    routeState.view === 'PROJECT_ELEVATORS' ||
    routeState.view === 'PROJECT_ELEVATOR_SPECS' ||
    routeState.view === 'PROJECT_GAD' ||
    routeState.view === 'PROJECT_KTOC_TDS'
  ) {
    const activeNav: ProjectNavSection =
      routeState.view === 'PROJECT_DASHBOARD'
        ? 'dashboard'
        : routeState.view === 'PROJECT_ELEVATORS' || routeState.view === 'PROJECT_ELEVATOR_SPECS'
          ? 'elevators'
          : routeState.view === 'PROJECT_GAD'
            ? 'gad'
            : 'ktoc-tds';
    return (
      <ProjectRouteContainer
        key={routeState.projectId}
        projectId={routeState.projectId}
        activeNav={activeNav}
        route={routeState}
        navigateTo={navigateTo}
      />
    );
  }

  if (routeState.view === 'GAD_HUB') {
    return (
      <GadWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onNewProject={() => navigateTo({ view: 'GAD_NEW_PROJECT' })}
        onOpenProject={(projectId) =>
          navigateTo({ view: 'GAD_PROJECT_STEP', projectId, step: null, search: '' })
        }
      />
    );
  }

  if (routeState.view === 'GAD_NEW_PROJECT') {
    return (
      <GadProjectSetupPage
        mode="create"
        onBackToWorkspaces={() => navigateTo({ view: 'GAD_HUB' })}
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onCreatedOrSaved={(created) =>
          navigateTo({
            view: 'GAD_PROJECT_STEP',
            projectId: created.projectId,
            step: 'upload',
            search: '',
          })
        }
      />
    );
  }

  if (routeState.view === 'GAD_PROJECT_STEP') {
    return (
      <GadProjectDetailPage
        key={routeState.projectId}
        projectId={routeState.projectId}
        step={routeState.step}
        search={routeState.search}
        onNavigateStep={(nextStep, opts) =>
          navigateTo(
            {
              view: 'GAD_PROJECT_STEP',
              projectId: routeState.projectId,
              step: nextStep,
              search: opts?.search ?? '',
            },
            Boolean(opts?.replace)
          )
        }
        onBackToWorkspaces={() => navigateTo({ view: 'GAD_HUB' })}
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
      />
    );
  }

  if (routeState.view === 'DWG_HUB') {
    return (
      <DwgWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onNewProject={() => navigateTo({ view: 'DWG_NEW_PROJECT' })}
        onOpenProject={(projectId) =>
          navigateTo({ view: 'DWG_PROJECT_STEP', projectId, step: null, search: '' })
        }
      />
    );
  }

  if (routeState.view === 'DWG_NEW_PROJECT') {
    return (
      <DwgProjectSetupPage
        mode="create"
        onBackToWorkspaces={() => navigateTo({ view: 'DWG_HUB' })}
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onCreatedOrSaved={(created) =>
          navigateTo({
            view: 'DWG_PROJECT_STEP',
            projectId: created.projectId,
            step: 'upload',
            search: '',
          })
        }
      />
    );
  }

  if (routeState.view === 'DWG_PROJECT_STEP') {
    return (
      <DwgProjectDetailPage
        key={routeState.projectId}
        projectId={routeState.projectId}
        step={routeState.step}
        search={routeState.search}
        onNavigateStep={(nextStep, opts) =>
          navigateTo(
            {
              view: 'DWG_PROJECT_STEP',
              projectId: routeState.projectId,
              step: nextStep,
              search: opts?.search ?? '',
            },
            Boolean(opts?.replace)
          )
        }
        onBackToWorkspaces={() => navigateTo({ view: 'DWG_HUB' })}
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
      />
    );
  }

  if (routeState.view === 'KTOC_TDS_HUB') {
    return (
      <KtocTdsWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
        onOpenProject={(projectId) => navigateTo({ view: 'KTOC_TDS_PROJECT', projectId })}
      />
    );
  }

  return (
    <KtocTdsProjectDetailPage
      projectId={routeState.projectId}
      onBackToWorkspaces={() => navigateTo({ view: 'KTOC_TDS_HUB' })}
      onSwitchMode={() => navigateTo({ view: 'PROJECTS_HOME' })}
    />
  );
};
