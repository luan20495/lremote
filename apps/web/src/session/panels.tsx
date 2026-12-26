import { APP_NAME, MAX_LONG_TEXT, SHORTCUTS, type LinkStats, type ViewerSession } from '@lremote/core';
import { useEffect, useState } from 'react';
import { shortcuts } from '../touch/shortcuts.js';

/** Shortcuts the local browser always keeps for itself, added to the shared list in the core. */
const TAKEN = {
  windows: [{ label: 'Đóng thẻ (Ctrl + W)', codes: ['ControlLeft', 'KeyW'] }, { label: 'Thẻ mới (Ctrl + T)', codes: ['ControlLeft', 'KeyT'] }],
  mac: [{ label: 'Đóng cửa sổ (⌘ W)', codes: ['MetaLeft', 'KeyW'] }, { label: 'Thẻ mới (⌘ T)', codes: ['MetaLeft', 'KeyT'] }],
};

export const HOME_TEXT = `Muốn ẩn cả thanh của trình duyệt: bấm Chia sẻ, chọn Thêm vào Màn hình chính, rồi mở ${APP_NAME} từ biểu tượng. Lần đầu có thể phải đăng nhập và duyệt lại.`;

export function KeysPanel({ touch, mac, swap, onTouchKeys, onKeys, onSwap }: {
  touch: boolean; mac: boolean; onTouchKeys: (codes: string[]) => void; onKeys: (codes: string[]) => void;
  /** null: both sides use the same modifiers. */
  swap: boolean | null; onSwap: (on: boolean) => void;
}) {
  const os = mac ? 'mac' : 'windows';
  return (
    <div className="panel" role="group" aria-label="Gửi phím">
      <div className="grid">{touch
        ? shortcuts(mac).map((k) => <button key={k.label} onClick={() => onTouchKeys(k.codes)}>{k.label}<small>{k.hint}</small></button>)
        : [...SHORTCUTS[os], ...TAKEN[os]].map(({ label, codes }) => <button key={label} onClick={() => onKeys(codes)}>{label}</button>)}</div>
      {swap !== null && (
        <label className="check"><input type="checkbox" checked={swap} onChange={(e) => onSwap(e.target.checked)} />Bàn phím rời: đổi Cmd và Ctrl cho khớp máy kia</label>
      )}
    </div>
  );
}

/** Listens for itself: new figures come every second, and drawing the whole session for them cost a phone several frames. */
export function Stats({ session }: { session: ViewerSession }) {
  const [stats, setStats] = useState<LinkStats | null>(session.lastStats);
  useEffect(() => session.on('stats', setStats), [session]);
  if (!stats) return <span className="stats" />;
  const parts = [stats.shrunk > 1 && 'Đang giảm nét vì mạng yếu', stats.pace !== 'full' && 'Đang nghỉ, chạm vào là chạy lại', stats.rttMs !== null && `${stats.rttMs} ms`, stats.fps !== null && `${Math.round(stats.fps)} hình/giây`, stats.network && { lan: 'cùng mạng', internet: 'nối thẳng qua internet', relay: 'qua máy chủ' }[stats.network]].filter(Boolean);
  const more = [stats.width && `${stats.width}×${stats.height}`, stats.codec, stats.kbps !== null && `${stats.kbps} kbps`, stats.latencyMs !== null && `trễ hình khoảng ${stats.latencyMs} ms`].filter(Boolean);
  return <span className="stats" title={more.join(', ')}>{parts.join(', ')}</span>;
}

export function TextPanel({ canType, canClip, sync, onSync, onType, onClip }: {
  canType: boolean; canClip: boolean; sync: boolean; onSync: (v: boolean) => void; onType: (t: string) => void; onClip: (t: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <div className="panel" role="group" aria-label="Gửi văn bản">
      <label>Soạn ở đây rồi gửi sang máy kia
        <textarea autoFocus rows={4} maxLength={MAX_LONG_TEXT} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="buttons">
        <button disabled={!text || !canClip} onClick={() => onClip(text)}>Đưa vào clipboard</button>
        <button className="primary" disabled={!text || !canType} onClick={() => onType(text)}>Gõ vào máy kia</button>
      </div>
      {canClip
        ? <label className="check"><input type="checkbox" checked={sync} onChange={(e) => onSync(e.target.checked)} />Đồng bộ clipboard khi sao chép và dán</label>
        : <p className="quiet">Máy kia đang tắt chia sẻ clipboard.</p>}
    </div>
  );
}
