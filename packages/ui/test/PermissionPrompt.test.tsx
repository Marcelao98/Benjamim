import type { PendingPermission } from '@benjamim/core';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionPrompt } from '../src/index.js';

const permission: PendingPermission = {
  requestId: 'r1',
  title: 'rm -rf build',
  options: [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
  ],
};

afterEach(cleanup);

describe('PermissionPrompt', () => {
  it('shows the request and every option the agent offered', () => {
    render(<PermissionPrompt permission={permission} onRespond={() => undefined} />);
    expect(screen.getByRole('alertdialog', { name: /rm -rf build/ })).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Allow once',
      'Always allow',
      'Reject',
    ]);
  });

  it('focuses the first option and answers on click', async () => {
    const onRespond = vi.fn();
    render(<PermissionPrompt permission={permission} onRespond={onRespond} />);
    expect(document.activeElement?.textContent).toBe('Allow once');
    await userEvent.click(screen.getByText('Reject'));
    expect(onRespond).toHaveBeenCalledWith('r1', 'reject');
  });

  it('supports keyboard navigation with arrows and Enter', async () => {
    const onRespond = vi.fn();
    render(<PermissionPrompt permission={permission} onRespond={onRespond} />);
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement?.textContent).toBe('Reject');
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement?.textContent).toBe('Allow once');
    await userEvent.keyboard('{ArrowLeft}{Enter}');
    expect(onRespond).toHaveBeenCalledWith('r1', 'reject');
  });

  it('answers cancelled on Escape', async () => {
    const onRespond = vi.fn();
    render(<PermissionPrompt permission={permission} onRespond={onRespond} />);
    await userEvent.keyboard('{Escape}');
    expect(onRespond).toHaveBeenCalledWith('r1', 'cancelled');
  });
});
