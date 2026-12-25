'use client';

import { severalWorkspaces } from '../../lib/mode';
import { InWorkspace, useSettings } from './parts';
import { PlatformConnections } from './platform-connections';
import { WorkspaceConnections } from './workspace-connections';

/**
 * AI connections (AD-151): the workspace's own with the ones shared with it, or the platform's. In
 * Personal the super-admin has the two in one list.
 */
export function AiConnections() {
  const { me, onDefault } = useSettings();
  return onDefault || (me.isSuperAdmin && !severalWorkspaces(me)) ? (
    <PlatformConnections />
  ) : (
    <InWorkspace>{(id) => <WorkspaceConnections workspaceId={id} />}</InWorkspace>
  );
}
