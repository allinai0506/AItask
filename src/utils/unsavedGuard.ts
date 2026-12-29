export type UnsavedLeaveGuard = (proceed: () => void, label?: string) => void;

let activeUnsavedGuard: UnsavedLeaveGuard | null = null;
let activeUnsavedDirtyCheck: (() => boolean) | null = null;

export function registerUnsavedGuard(
  guard: UnsavedLeaveGuard | null,
  isDirty?: (() => boolean) | null
): void {
  activeUnsavedGuard = guard;
  activeUnsavedDirtyCheck = guard ? isDirty ?? null : null;
}

export function hasActiveUnsavedChanges(): boolean {
  if (!activeUnsavedGuard) return false;
  return activeUnsavedDirtyCheck ? activeUnsavedDirtyCheck() : true;
}

export function requestGuardedNavigation(proceed: () => void, label?: string): boolean {
  if (activeUnsavedGuard && hasActiveUnsavedChanges()) {
    activeUnsavedGuard(proceed, label);
    return false;
  }
  proceed();
  return true;
}
