import { useCallback } from 'react';
import type { WorkspaceMessage } from '../domain/types';
import { useWorkspace } from './WorkspaceProvider';

/** Answers a question card, wherever it is shown. A failure shows in the shell's banner. */
export function useAnswer() {
  const { snapshot, executeCommand } = useWorkspace();
  const workspaceId = snapshot.workspaceId;
  return useCallback((message: WorkspaceMessage, text: string) => {
    const question = message.question;
    const command = question?.kind === 'documents' && /^approve/i.test(text)
      ? { type: 'prd.accept' as const, workspaceId, artifactId: 'art-prd' }
      : { type: 'sme.directive.submit' as const, workspaceId, meetId: message.meetId, directive: text, ...(question ? { questionId: question.id } : {}) };
    void executeCommand(command).catch(() => undefined);
  }, [workspaceId, executeCommand]);
}
