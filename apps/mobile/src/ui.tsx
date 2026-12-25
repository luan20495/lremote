import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { deviceCode, type DeviceView } from '@lremote/core';
import { onBack } from './lib/native.ts';

const PATHS = {
  keyboard: 'M3 6.5h18v11H3zM6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8',
  pointer: 'M6 3.5l12.5 8.2-5.6 1.2-3 5.1z',
  finger: 'M9 11V5.2a1.6 1.6 0 013.2 0V10l4.6 1.1a2.4 2.4 0 011.8 2.7l-.7 4.1a3.4 3.4 0 01-3.4 2.9h-2.7a3.6 3.6 0 01-2.9-1.5L5.4 14.500a1.5 1.5 0 012.3-1.9L9 13.800',
  command: 'M9 9H6.800A2.300 2.300 0 119 6.700zm0 0v6m0-6h6m-6 6H6.800A2.300 2.300 0 109 17.300zm0 0h6m0 0V9m0 6h2.200A2.300 2.300 0 1115 17.300zm0-6h2.200A2.300 2.300 0 1015 6.700z',
  screens: 'M3 5h12v9H3zM18 9h3v10H9v-2',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  end: 'M6.500 6.500l11 11M17.500 6.500l-11 11',
  mac: 'M4 5h16v11H4zM2 19.500h20',
  windows: 'M3 5h18v12H3zM9 20.500h6M12 17v3.500',
  phone: 'M7 3h10v18H7zM11 18h2',
  web: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500',
  down: 'M6 9.500l6 6 6-6',
  back: 'M14.500 5.500L8 12l6.500 6.500',
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, size = 24 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width={name === 'more' ? 3 : 1.7} aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);
export const deviceIcon = (d: DeviceView): IconName =>
  d.platform === 'mac' ? 'mac' : d.platform === 'windows' || d.platform === 'linux' ? 'windows' : d.platform === 'web' ? 'web' : 'phone';
export const PLATFORM: Record<DeviceView['platform'], string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', ios: 'iPhone, iPad', android: 'Android', web: 'Trình duyệt' };

export function Button({ busy, kind = 'main', ...p }: JSX.IntrinsicElements['button'] & { busy?: boolean; kind?: 'main' | 'plain' | 'danger' }) {
  return <button type="button" {...p} class={`btn ${kind}`} disabled={busy || p.disabled} aria-busy={busy} />;
}

/** Slides up from the bottom on phones; a centred dialog on tablets. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Runs before paint, so a quick press of the back button still closes this sheet.
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return onBack(() => close.current());
  }, []);
  return (
    <div class="veil" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header><h2>{title}</h2><button type="button" class="close" onClick={onClose}>Đóng</button></header>
        <div class="body">{children}</div>
      </div>
    </div>
  );
}

/** Password field with a show button and a warning when a Vietnamese input method has added accents. */
export function Password({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <div class="password">
      <label>Mật khẩu
        <input name="password" type={shown ? 'text' : 'password'} value={value} onInput={(e) => onChange(e.currentTarget.value)}
          autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck={false} required />
      </label>
      <button type="button" aria-pressed={shown} aria-label="Hiện mật khẩu" onClick={() => setShown(!shown)}>{shown ? 'Ẩn' : 'Hiện'}</button>
      {/[^\x20-\x7e]/.test(value) && <p class="caution" role="status">Mật khẩu đang có chữ có dấu, thường do bộ gõ tiếng Việt tự thêm. Bấm Hiện để xem lại.</p>}
    </div>
  );
}

/** A device's 12-character code, compared by eye. */
export function Code({ publicKey }: { publicKey: string }) {
  const [code, setCode] = useState('');
  useEffect(() => void deviceCode(publicKey).then(setCode), [publicKey]);
  return <output class="code" aria-label={`Mã ${code.split('').join(' ')}`}>{code ? code.split('-').map((p) => <span key={p}>{p}</span>) : <span>&nbsp;</span>}</output>;
}

export function ago(iso: string | null): string {
  if (!iso) return 'chưa từng mở';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'vừa xong';
  if (m < 60) return `${m} phút trước`;
  if (m < 60 * 24) return `${Math.round(m / 60)} giờ trước`;
  return new Date(iso).toLocaleDateString('vi-VN');
}

export const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Có lỗi xảy ra.');
