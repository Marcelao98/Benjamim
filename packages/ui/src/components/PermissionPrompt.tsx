import type { PendingPermission } from '@benjamim/core';
import { useEffect, useId, useRef } from 'react';
import styles from '../ui.module.css';

export interface PermissionPromptProps {
  permission: PendingPermission;
  onRespond: (requestId: string, optionId: string) => void;
}

/** Blocking, keyboard-navigable prompt. Escape answers `cancelled`. */
export function PermissionPrompt({ permission, onRespond }: PermissionPromptProps) {
  const titleId = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    buttons.current[0]?.focus();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const index = buttons.current.indexOf(document.activeElement as HTMLButtonElement);
    const count = permission.options.length;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      buttons.current[(index + 1) % count]?.focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons.current[(index - 1 + count) % count]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onRespond(permission.requestId, 'cancelled');
    }
  };

  return (
    <div
      className={styles.permission}
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <p id={titleId}>
        <span className={styles.permissionLabel}>Permission requested</span>
        <code>{permission.title}</code>
      </p>
      <div className={styles.permissionOptions}>
        {permission.options.map((option, i) => (
          <button
            key={option.optionId}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            data-kind={option.kind}
            onClick={() => onRespond(permission.requestId, option.optionId)}
          >
            {option.name}
          </button>
        ))}
      </div>
    </div>
  );
}
