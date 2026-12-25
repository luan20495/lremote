/** What every screen of the main window uses. */
import { ApiError, deviceCode, IndexedDbStore, LRemoteClient, PASSWORD_MIN } from '@lremote/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export const client = new LRemoteClient({ store: new IndexedDbStore('lremote', 'noidesk') });
export const PLATFORM_NAME: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux (thử nghiệm)', ios: 'iPhone, iPad', android: 'Android', web: 'Trình duyệt' };
export const PASSWORD_HINT = `Ít nhất ${PASSWORD_MIN} ký tự.`;
/** Electron prefixes errors from the main process with English text; strip it. */
export const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (\w*Error|\w*Exception): /, '') : 'Có lỗi xảy ra.');
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : 'chưa có');

export function useCode(publicKey: string | undefined): string {
  const [code, setCode] = useState('');
  useEffect(() => void (publicKey && deviceCode(publicKey).then(setCode)), [publicKey]);
  return code;
}

export function Dialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return <dialog ref={ref} onClose={onClose}>{children}</dialog>;
}

/** Six digits from an authenticator app, or a recovery code where the server takes one. */
export function CodeField({ value, onChange, recovery }: { value: string; onChange: (v: string) => void; recovery?: boolean }) {
  return (
    <label><span>Mã xác thực</span><input required autoComplete="one-time-code" inputMode={recovery ? 'text' : 'numeric'} spellCheck={false} maxLength={60} value={value} onChange={(e) => onChange(e.target.value)} placeholder="123456" />
      <small className="muted">Mở ứng dụng xác thực trên điện thoại, nhập mã 6 số của LRemote.{recovery && ' Mất điện thoại thì nhập một mã khôi phục.'}</small></label>
  );
}

/** Asks for the account's password, and for the code where the second step is on and `code` says that this needs it. */
export function Confirm({ title, children, button, danger, code, onClose, run }: { title: string; children?: ReactNode; button: string; danger?: boolean; code?: boolean | 'recovery'; onClose: () => void; run: (password: string, code: string) => Promise<unknown> }) {
  const [password, setPassword] = useState('');
  const [digits, setDigits] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await run(password, digits);
      onClose();
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.code === 'bad_credentials') setPassword('');
      if (e instanceof ApiError && e.code === 'bad_code') setDigits('');
      setBusy(false);
    }
  };
  return (
    <Dialog onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2>{title}</h2>
        {children}
        <Password label="Mật khẩu của tài khoản" value={password} onChange={(v) => { setPassword(v); setError(''); }} />
        {code && <CodeField recovery={code === 'recovery'} value={digits} onChange={(v) => { setDigits(v); setError(''); }} />}
        {error && <p className="bad" role="alert">{error}</p>}
        <div className="row"><span className="grow" /><button type="button" onClick={onClose}>Huỷ</button><button className={danger ? 'danger' : 'primary'} disabled={busy}>{busy ? 'Đang xử lý…' : button}</button></div>
      </form>
    </Dialog>
  );
}

/** Password field with a show button and a warning when a Vietnamese input method slipped accents in. */
export function Password({ label, value, onChange, create, hint }: { label: string; value: string; onChange: (v: string) => void; create?: boolean; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <label><span>{label}</span>
      <div className="row"><input required type={show ? 'text' : 'password'} autoComplete={create ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Ẩn' : 'Hiện'}</button></div>
      {hint && <small className="muted">{hint}</small>}
      {/[^\x20-\x7e]/.test(value) && <small className="caution" role="status">Mật khẩu đang có chữ có dấu, thường do bộ gõ tiếng Việt tự thêm. Bấm Hiện để xem lại, hoặc tắt bộ gõ rồi gõ lại.</small>}
    </label>
  );
}
