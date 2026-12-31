import { useWorkspace } from '../../../state/WorkspaceProvider';

export const useStreamHealth = () => useWorkspace().streamHealth;
