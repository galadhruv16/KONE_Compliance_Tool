import React, { useEffect, useState } from 'react';
import { ErrorBoundary } from './components/common/ErrorBoundary.js';
import { GadProjectDetailPage } from './pages/GadProjectDetailPage.js';
import { GadProjectSetupPage } from './pages/GadProjectSetupPage.js';
import { GadWorkspacesPage } from './pages/GadWorkspacesPage.js';
import { KtocTdsProjectDetailPage } from './pages/KtocTdsProjectDetailPage.js';
import { KtocTdsWorkspacesPage } from './pages/KtocTdsWorkspacesPage.js';
import { ModeSelectorPage } from './pages/ModeSelectorPage.js';
import { DwgProjectDetailPage } from './pages/dwg/DwgProjectDetailPage.js';
import { DwgProjectSetupPage } from './pages/dwg/DwgProjectSetupPage.js';
import { DwgWorkspacesPage } from './pages/dwg/DwgWorkspacesPage.js';
import type { GadProjectStep } from './types/gad.js';
import type { DwgProjectStep } from './types/dwg.js';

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
  | { view: 'HOME' }
  | { view: 'GAD_HUB' }
  | { view: 'GAD_NEW_PROJECT' }
  | { view: 'GAD_PROJECT_STEP'; projectId: string; step: GadProjectStep | null; search: string }
  | { view: 'DWG_HUB' }
  | { view: 'DWG_NEW_PROJECT' }
  | { view: 'DWG_PROJECT_STEP'; projectId: string; step: DwgProjectStep | null; search: string }
  | { view: 'KTOC_TDS_HUB' }
  | { view: 'KTOC_TDS_PROJECT'; projectId: string };

function resolveRouteFromLocation(pathname: string, search: string): AppRouteState {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  if (cleaned === '/gads/new') {
    return { view: 'GAD_NEW_PROJECT' };
  }
  const gadStepMatch = cleaned.match(/^\/gads\/projects\/([^/]+)\/([^/]+)$/);
  if (gadStepMatch?.[1] && gadStepMatch?.[2]) {
    try {
      const projectId = decodeURIComponent(gadStepMatch[1]);
      const rawStep = decodeURIComponent(gadStepMatch[2]) as GadProjectStep;
      return {
        view: 'GAD_PROJECT_STEP',
        projectId,
        step: VALID_STEPS.has(rawStep) ? rawStep : null,
        search,
      };
    } catch {
      return { view: 'GAD_HUB' };
    }
  }
  const gadProjectMatch = cleaned.match(/^\/gads\/projects\/([^/]+)$/);
  if (gadProjectMatch?.[1]) {
    try {
      return {
        view: 'GAD_PROJECT_STEP',
        projectId: decodeURIComponent(gadProjectMatch[1]),
        step: null,
        search,
      };
    } catch {
      return { view: 'GAD_HUB' };
    }
  }
  if (cleaned === '/gads' || cleaned.startsWith('/gads/')) {
    return { view: 'GAD_HUB' };
  }

  if (cleaned === '/dwg-gads/new') {
    return { view: 'DWG_NEW_PROJECT' };
  }
  const dwgStepMatch = cleaned.match(/^\/dwg-gads\/projects\/([^/]+)\/([^/]+)$/);
  if (dwgStepMatch?.[1] && dwgStepMatch?.[2]) {
    try {
      const projectId = decodeURIComponent(dwgStepMatch[1]);
      const rawStep = decodeURIComponent(dwgStepMatch[2]) as DwgProjectStep;
      return {
        view: 'DWG_PROJECT_STEP',
        projectId,
        step: DWG_VALID_STEPS.has(rawStep) ? rawStep : null,
        search,
      };
    } catch {
      return { view: 'DWG_HUB' };
    }
  }
  const dwgProjectMatch = cleaned.match(/^\/dwg-gads\/projects\/([^/]+)$/);
  if (dwgProjectMatch?.[1]) {
    try {
      return {
        view: 'DWG_PROJECT_STEP',
        projectId: decodeURIComponent(dwgProjectMatch[1]),
        step: null,
        search,
      };
    } catch {
      return { view: 'DWG_HUB' };
    }
  }
  if (cleaned === '/dwg-gads' || cleaned.startsWith('/dwg-gads/')) {
    return { view: 'DWG_HUB' };
  }

  const ktocProjectMatch = cleaned.match(/^\/ktoc-tds\/projects\/([^/]+)$/);
  if (ktocProjectMatch?.[1]) {
    try {
      return { view: 'KTOC_TDS_PROJECT', projectId: decodeURIComponent(ktocProjectMatch[1]) };
    } catch {
      return { view: 'KTOC_TDS_HUB' };
    }
  }
  if (cleaned === '/ktoc-tds' || cleaned.startsWith('/ktoc-tds/')) {
    return { view: 'KTOC_TDS_HUB' };
  }

  return { view: 'HOME' };
}

function buildPathFromRoute(route: AppRouteState): string {
  switch (route.view) {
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

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AppRouter />
    </ErrorBoundary>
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

  const navigateTo = (nextRoute: AppRouteState, replace = false) => {
    const targetPath = buildPathFromRoute(nextRoute);
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (currentFull !== targetPath) {
      if (replace) {
        window.history.replaceState({}, '', targetPath);
      } else {
        window.history.pushState({}, '', targetPath);
      }
    }
    setRouteState(nextRoute);
  };

  if (routeState.view === 'HOME') {
    return (
      <ModeSelectorPage
        onSelectCompareGads={() => navigateTo({ view: 'GAD_HUB' })}
        onSelectCompareKtocTds={() => navigateTo({ view: 'KTOC_TDS_HUB' })}
        onSelectCompareDwgGads={() => navigateTo({ view: 'DWG_HUB' })}
      />
    );
  }

  if (routeState.view === 'GAD_HUB') {
    return (
      <GadWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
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
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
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
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
      />
    );
  }

  if (routeState.view === 'DWG_HUB') {
    return (
      <DwgWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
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
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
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
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
      />
    );
  }

  if (routeState.view === 'KTOC_TDS_HUB') {
    return (
      <KtocTdsWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
        onOpenProject={(projectId) => navigateTo({ view: 'KTOC_TDS_PROJECT', projectId })}
      />
    );
  }

  return (
    <KtocTdsProjectDetailPage
      projectId={routeState.projectId}
      onBackToWorkspaces={() => navigateTo({ view: 'KTOC_TDS_HUB' })}
      onSwitchMode={() => navigateTo({ view: 'HOME' })}
    />
  );
};
