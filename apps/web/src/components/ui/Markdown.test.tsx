import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Markdown } from './Markdown';

it('renders what the team writes, and markup in it stays text', () => {
  const { container } = render(<Markdown text={'---\ntype: x\n---\n# Title\n\nA **bold** `code` <img src=x onerror=alert(1)>\n\n- one\n  wrapped\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nlet x\n```\n#nospace\n| lone'} />);
  expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['one wrapped', 'two']);
  expect(screen.getByRole('cell', { name: '2' })).toBeInTheDocument();
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toContain('| lone');
  expect(container.textContent).not.toContain('type: x');
});
