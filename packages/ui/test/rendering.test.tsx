import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { diffLines, Markdown, MessageList } from '../src/index.js';

afterEach(cleanup);

describe('Markdown', () => {
  it('renders common syntax', () => {
    const { container } = render(
      <Markdown
        text={
          '# Title\n\nSome **bold** and *em* and `code`.\n\n- a\n- b\n\n```ts\nconst x = 1;\n```\n\n[docs](https://example.com)'
        }
      />,
    );
    expect(container.querySelector('h3')?.textContent).toBe('Title');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('em')?.textContent).toBe('em');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('pre code')?.textContent).toBe('const x = 1;');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.querySelector('a')?.getAttribute('rel')).toContain('noopener');
  });

  it('never renders raw HTML or unsafe links', () => {
    const { container } = render(
      <Markdown
        text={'<img src=x onerror="alert(1)"> <script>alert(1)</script> [x](javascript:alert(1))'}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<img src=x');
  });
});

describe('diffLines', () => {
  it('pairs removed and added lines side by side', () => {
    const rows = diffLines('a\nb\nc', 'a\nB\nc\nd');
    expect(rows.map((r) => [r.left.type, r.right.type])).toEqual([
      ['same', 'same'],
      ['removed', 'added'],
      ['same', 'same'],
      ['empty', 'added'],
    ]);
    expect(rows[1]).toMatchObject({
      left: { text: 'b', number: 2 },
      right: { text: 'B', number: 2 },
    });
  });

  it('treats a missing old text as a new file', () => {
    expect(
      diffLines('', 'x\ny').every((r) => r.right.type === 'added' && r.left.type === 'empty'),
    ).toBe(true);
  });
});

describe('MessageList', () => {
  it('is an aria-live log and shows tool calls and switch markers', () => {
    const { container, getByRole } = render(
      <MessageList
        busy
        items={[
          { key: 'u', type: 'user', text: 'hi' },
          {
            key: 't',
            type: 'tool',
            toolCallId: 't',
            title: 'Edit a.ts',
            kind: 'edit',
            status: 'completed',
            content: [{ type: 'diff', path: '/a.ts', oldText: 'x', newText: 'y' }],
          },
          { key: 's', type: 'agent_switched', from: 'opencode', to: 'codex', strategy: 'replay' },
        ]}
        agentLabel={(id) => id.toUpperCase()}
      />,
    );
    expect(getByRole('log').getAttribute('aria-live')).toBe('polite');
    expect(container.querySelector('details[open] code')?.textContent).toBe('/a.ts');
    expect(getByRole('note').textContent).toContain('Switched from OPENCODE to CODEX');
    expect(getByRole('note').textContent).toContain('internal state');
  });
});
