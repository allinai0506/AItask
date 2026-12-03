import { createContext, ReactNode, useContext, useEffect, useRef } from 'react';
import { getApiCacheGeneration } from '../services/apiClient';

// Default is `true` so global shell components outside Keep-Alive wrappers (e.g., AppShell dialogs) remain active.
const ModuleVisibilityContext = createContext<boolean>(true);

export function ModuleVisibilityProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <ModuleVisibilityContext.Provider value={active}>
      {children}
    </ModuleVisibilityContext.Provider>
  );
}

export function useIsModuleActive(): boolean {
  return useContext(ModuleVisibilityContext);
}

/**
 * Pure transition predicate for Keep-Alive module reactivation (I4a):
 * Returns true iff the module transitioned hidden -> visible AND either a mutating API call
 * advanced cacheGeneration or a domain store signature changed while inactive.
 */
export function shouldRefreshOnReactivation(params: {
  wasActive: boolean;
  isActive: boolean;
  lastSeenGen: number;
  currentGen: number;
  lastSeenExtra?: number | string;
  currentExtra?: number | string;
}): boolean {
  if (params.wasActive || !params.isActive) return false;
  return params.currentGen !== params.lastSeenGen || params.currentExtra !== params.lastSeenExtra;
}

/**
 * Fires `onRefresh` silently when a kept-alive module transitions from hidden -> visible
 * AND at least one mutating API request occurred while it was inactive (fixes I4a).
 */
export function useRefreshOnModuleReactivated(
  onRefresh: () => void,
  extraStaleVersion?: number | string
): void {
  const isActive = useIsModuleActive();
  const wasActiveRef = useRef(isActive);
  const lastSeenGenRef = useRef(getApiCacheGeneration());
  const lastSeenExtraRef = useRef(extraStaleVersion);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    const currentGen = getApiCacheGeneration();
    const shouldRefresh = shouldRefreshOnReactivation({
      wasActive: wasActiveRef.current,
      isActive,
      lastSeenGen: lastSeenGenRef.current,
      currentGen,
      lastSeenExtra: lastSeenExtraRef.current,
      currentExtra: extraStaleVersion,
    });
    wasActiveRef.current = isActive;

    if (shouldRefresh) {
      lastSeenGenRef.current = currentGen;
      lastSeenExtraRef.current = extraStaleVersion;
      onRefreshRef.current();
    } else if (isActive) {
      lastSeenGenRef.current = currentGen;
      lastSeenExtraRef.current = extraStaleVersion;
    }
  }, [isActive, extraStaleVersion]);
}
