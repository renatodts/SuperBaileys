import type { NumberItem } from './types';

/**
 * Devices shows the numbers of one workspace (130-devices-workspace); those of the others are given apart, so
 * that one that stopped is not hidden. `here` is null while the list or the workspace is not known.
 */
export function numbersOf(
  numbers: readonly NumberItem[] | null,
  workspaceId: string,
): { here: NumberItem[] | null; elsewhere: NumberItem[] } {
  if (!numbers || !workspaceId) return { here: null, elsewhere: [] };
  return {
    here: numbers.filter((n) => n.workspace.id === workspaceId),
    elsewhere: numbers.filter((n) => n.workspace.id !== workspaceId),
  };
}

/** Devices, open on one workspace. */
export const numbersHref = (workspaceId: string) => `/numbers?workspace=${workspaceId}`;
