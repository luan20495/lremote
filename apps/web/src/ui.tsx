import { PASSWORD_MAX } from '@lremote/core';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorText } from './env.js';
import { Eye, EyeOff } from './icons.js';

function Modal({ title, className, hold, onClose, children }: { title: string; className: string; hold?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className={className} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (!hold && e.target === e.currentTarget) onClose(); }}>
      <div className="inner">{children}</div>
    </dialog>
  );
}

/**
 * A sheet: rises from the bottom on a phone, stands in the middle elsewhere.
 * With `onSubmit` it is a form. Such a sheet is tall on a phone, so that the phone's keyboard does not cover its fields.
 */
export function Sheet({ title, onClose, action, onSubmit, children }: { title: string; onClose: () => void; action?: { label: string; disabled: boolean }; onSubmit?: () => void; children: ReactNode }) {
  const head = (
    <header>
      <button type="button" className="plain" onClick={onClose}>{action && !action.disabled ? 'Huỷ' : 'Đóng'}</button>
      <h2>{title}</h2>
      {action ? <button className="plain strong" disabled={action.disabled}>{action.label}</button> : <span />}
    </header>
  );
  return (
    <Modal title={title} className={`sheet ${onSubmit ? 'tall' : ''}`} hold={onSubmit !== undefined} onClose={onClose}>
      {onSubmit ? <form onSubmit={submitting(onSubmit)}>{head}{children}</form> : <>{head}{children}</>}
    </Modal>
  );
}

/** Asks before something that cannot be undone. The buttons stack, with the way out at the bottom. */
export function Ask({ title, cancel = 'Huỷ', onClose, onSubmit, children, buttons }: { title: string; cancel?: string; onClose: () => void; /** Makes it a form, for a question with fields. */ onSubmit?: () => void; children?: ReactNode; buttons: ReactNode }) {
  const inner = (
    <>
      <h2>{title}</h2>
      {children}
      <div className="stacked">{buttons}<button type="button" onClick={onClose}>{cancel}</button></div>
    </>
  );
  return (
    <Modal title={title} className="ask" hold={onSubmit !== undefined} onClose={onClose}>
      {onSubmit ? <form onSubmit={submitting(onSubmit)}>{inner}</form> : inner}
    </Modal>
  );
}

/** Rows that belong together, with an optional heading above and a note below. */
export function Group({ title, note, children }: { title?: string | undefined; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="group" aria-labelledby={title ? id : undefined}>
      {title && <h3 id={id}>{title}</h3>}
      <ul>{children}</ul>
      {note && <p className="note">{note}</p>}
    </section>
  );
}

export const Fact = ({ name, children }: { name: string; children: ReactNode }) => <li className="fact"><span>{name}</span><span className="value">{children}</span></li>;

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

/** One line of a form group: a short label and its field. `label` is the full name for screen readers. */
export function Field({ label, short, children, below }: { label: string; short: string; children: (props: { id: string; 'aria-label': string }) => ReactNode; below?: ReactNode }) {
  const id = useId();
  return (
    <li className="field">
      <label htmlFor={id} aria-hidden="true">{short}</label>
      {children({ id, 'aria-label': label })}
      {below}
    </li>
  );
}

/** Where the question is who is there, a password that the browser fills in by itself would be no answer. Safari asks for the person before it does, and would offer to make up a new one here. */
const NOT_FILLED = /Chrome|Firefox/.test(navigator.userAgent) ? 'new-password' : 'off';

/** Password field with a show button and a warning when a Vietnamese input method has added accents. */
export function PasswordField({ label, short, value, onChange, fresh, asked }: { label: string; short: string; value: string; onChange: (v: string) => void; fresh?: boolean; asked?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} short={short} below={/[^\x20-\x7e]/.test(value) && <small className="warn-text" role="status">Mật khẩu đang có chữ có dấu. Nếu không cố ý, hãy tắt bộ gõ tiếng Việt rồi gõ lại.</small>}>{(props) => (
      <>
        <input {...props} type={shown ? 'text' : 'password'} autoComplete={asked ? NOT_FILLED : fresh ? 'new-password' : 'current-password'} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required maxLength={PASSWORD_MAX} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="round" aria-pressed={shown} aria-label={`${shown ? 'Ẩn' : 'Hiện'} ${label.toLowerCase()}`} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={22} /> : <Eye size={22} />}</button>
      </>
    )}</Field>
  );
}

/** Six digits from an authenticator app, or a recovery code where the server takes one. */
export function CodeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Mã xác thực" short="Mã">{(f) => (
      <input {...f} required autoComplete="one-time-code" inputMode="text" autoCapitalize="characters" spellCheck={false} maxLength={60} placeholder="123456" value={value} onChange={(e) => onChange(e.target.value)} />
    )}</Field>
  );
}

export const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

export const submitting = (fn: () => void) => (e: FormEvent) => {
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
