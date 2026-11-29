import { forwardRef, useId, useImperativeHandle, useRef, useState } from 'react';
import styles from '../ui.module.css';

export interface ComposerProps {
  onSend: (text: string) => void;
  onCancel?: () => void;
  busy?: boolean;
  disabled?: boolean;
  placeholder?: string;
}

export interface ComposerHandle {
  focus(): void;
}

/** Enter sends, Shift+Enter adds a line. */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { onSend, onCancel, busy, disabled, placeholder = 'Message the agent…' },
  handle,
) {
  const [text, setText] = useState('');
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(handle, () => ({ focus: () => ref.current?.focus() }));

  const submit = () => {
    const value = text.trim();
    if (!value || disabled) return;
    onSend(value);
    setText('');
    ref.current?.focus();
  };

  return (
    <form
      className={styles.composer}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className={styles.visuallyHidden} htmlFor={id}>
        Message
      </label>
      <textarea
        id={id}
        ref={ref}
        value={text}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        // biome-ignore lint/a11y/noAutofocus: the composer is the primary input of the panel
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {busy && onCancel ? (
        <button type="button" className={styles.cancel} onClick={onCancel}>
          Stop
        </button>
      ) : null}
      <button type="submit" className={styles.send} disabled={disabled || !text.trim()}>
        Send
      </button>
    </form>
  );
});
