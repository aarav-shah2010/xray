import { useSyncExternalStore } from 'react';
let state = { count: 0, other: 0 }; const subs = new Set<() => void>();
export const bump = (): void => { state = { ...state, count: state.count + 1 }; subs.forEach((f) => f()); };
export function useStore<T>(pick: (s: typeof state) => T): T { return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => pick(state)); }
