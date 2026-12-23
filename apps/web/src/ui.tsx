import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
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

/** Chạy một việc bất đồng bộ: khoá nút khi đang chạy và giữ câu lỗi để hiện ra. */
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

export const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);

export const onSubmit = (fn: () => void) => (e: FormEvent) => {
  e.preventDefault();
  fn();
};

export function Code({ children }: { children: string }) {
  return <code className="code">{children || '····-····-····'}</code>;
}
