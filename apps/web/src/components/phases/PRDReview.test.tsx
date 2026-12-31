import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PRDReview } from './PRDReview';

it('shows what has been written so far while there is nothing to read', () => {
  render(<PRDReview documents={[]} awaitingDecision={false} onAccept={() => undefined} onRequestChanges={() => undefined} progress={[{ id: 'e-1', timestamp: '22:00', text: 'The first draft of the PRD is written.' }]} />);
  expect(screen.getByRole('list', { name: 'Progress' }).textContent).toContain('The first draft of the PRD is written.');
});
