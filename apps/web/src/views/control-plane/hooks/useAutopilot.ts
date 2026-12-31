import { useCallback, useEffect, useState } from 'react';
import { useWorkspace } from '../../../state/WorkspaceProvider';
import { useScrum } from '../context/ScrumContext';

/** Who answers the routine approvals. In the demo it is only a switch; with a real team it is the setting the gateway keeps (the Standup screen shows the same one). */
export function useAutopilot(): [boolean, (on: boolean) => void, boolean] {
  const { repository, live, snapshot } = useWorkspace();
  const { autopilot, setAutopilot } = useScrum();
  const [on, setOn] = useState(false);
  const api = live ? repository.standup : undefined;
  const id = snapshot.workspaceId;
  useEffect(() => {
    let active = true;
    void api?.listMeetings(id).then((listing) => { if (active) setOn(listing.autopilot); }).catch(() => undefined);
    return () => { active = false; };
  }, [api, id]);
  const change = useCallback((next: boolean) => {
    if (!api) return;
    setOn(next);
    api.setControl(id, next ? 'autopilot' : 'human').then((r) => setOn(r.mode === 'autopilot'), () => setOn(!next));
  }, [api, id]);
  return live ? [on, change, Boolean(api)] : [autopilot, setAutopilot, true];
}
