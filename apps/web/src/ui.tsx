import { PASSWORD_MAX } from '@noidesk/core';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorText } from './env.js';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

/** Runs an async action: disables the button meanwhile and keeps the error message for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** Password field with a show button and a warning when a Vietnamese input method has added accents. */
export function PasswordField({ label, value, onChange, fresh, hint }: { label: string; value: string; onChange: (v: string) => void; fresh?: boolean; hint?: string }) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="with-button">
        <input id={id} type={shown ? 'text' : 'password'} autoComplete={fresh ? 'new-password' : 'current-password'} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required maxLength={PASSWORD_MAX} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" aria-pressed={shown} aria-label={`${shown ? 'Ẩn' : 'Hiện'} ${label.toLowerCase()}`} onClick={() => setShown(!shown)}>{shown ? 'Ẩn' : 'Hiện'}</button>
      </div>
      {hint && <small>{hint}</small>}
      {/[^\x20-\x7e]/.test(value) && <small className="warn-text" role="status">Mật khẩu đang có chữ có dấu. Nếu không cố ý, hãy tắt bộ gõ tiếng Việt rồi gõ lại.</small>}
    </div>
  );
}

export const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);

export const onSubmit = (fn: () => void) => (e: FormEvent) => {
  e.preventDefault();
  fn();
};

/** Shown while the message channel is not open. After a while it says what to check. */
export function LinkNote({ text }: { text: string }) {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setStuck(true), 12_000);
    return () => clearTimeout(t);
  }, []);
  if (!stuck) return <>{text}</>;
  return <>Chưa nối được tới máy chủ, nên chưa điều khiển được máy nào. Kiểm tra mạng và app trên máy chủ.</>;
}

export function Code({ children }: { children: string }) {
  return <code className="code">{children || '····-····-····'}</code>;
}
