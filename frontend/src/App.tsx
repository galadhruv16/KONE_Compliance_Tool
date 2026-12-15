import React, { useEffect, useState } from 'react';
import { GadProjectDetailPage } from './pages/GadProjectDetailPage.js';
import { GadWorkspacesPage } from './pages/GadWorkspacesPage.js';
import { KtocTdsProjectDetailPage } from './pages/KtocTdsProjectDetailPage.js';
import { KtocTdsWorkspacesPage } from './pages/KtocTdsWorkspacesPage.js';
import { ModeSelectorPage } from './pages/ModeSelectorPage.js';

type AppRouteState =
  | { view: 'HOME' }
  | { view: 'GAD_HUB' }
  | { view: 'GAD_PROJECT'; projectId: string }
  | { view: 'KTOC_TDS_HUB' }
  | { view: 'KTOC_TDS_PROJECT'; projectId: string };

function resolveRouteFromPath(pathname: string): AppRouteState {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  const gadProjectMatch = cleaned.match(/^\/gads\/projects\/([^/]+)$/);
  if (gadProjectMatch?.[1]) {
    try {
      return { view: 'GAD_PROJECT', projectId: decodeURIComponent(gadProjectMatch[1]) };
    } catch {
      return { view: 'GAD_HUB' };
    }
  }
  if (cleaned === '/gads' || cleaned.startsWith('/gads/')) {
    return { view: 'GAD_HUB' };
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
    case 'GAD_PROJECT':
      return `/gads/projects/${encodeURIComponent(route.projectId)}`;
    case 'KTOC_TDS_HUB':
      return '/ktoc-tds';
    case 'KTOC_TDS_PROJECT':
      return `/ktoc-tds/projects/${encodeURIComponent(route.projectId)}`;
    default:
      return '/';
  }
}

export const App: React.FC = () => {
  const [routeState, setRouteState] = useState<AppRouteState>(() =>
    resolveRouteFromPath(window.location.pathname)
  );

  useEffect(() => {
    const handlePopState = () => {
      setRouteState(resolveRouteFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigateTo = (nextRoute: AppRouteState) => {
    const targetPath = buildPathFromRoute(nextRoute);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRouteState(nextRoute);
  };

  if (routeState.view === 'HOME') {
    return (
      <ModeSelectorPage
        onSelectCompareGads={() => navigateTo({ view: 'GAD_HUB' })}
        onSelectCompareKtocTds={() => navigateTo({ view: 'KTOC_TDS_HUB' })}
      />
    );
  }

  if (routeState.view === 'GAD_HUB') {
    return (
      <GadWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
        onOpenProject={(projectId) => navigateTo({ view: 'GAD_PROJECT', projectId })}
      />
    );
  }

  if (routeState.view === 'GAD_PROJECT') {
    return (
      <GadProjectDetailPage
        projectId={routeState.projectId}
        onBackToWorkspaces={() => navigateTo({ view: 'GAD_HUB' })}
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
