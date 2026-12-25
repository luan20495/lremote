import type { LinkStats } from '@lremote/core';
import { GESTURES, mainKeys, modLabel, modOrder, moreKeys, type Mod, type Mode } from '@lremote/core/touch';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { shortcuts, systemFirst } from '../lib/shortcuts.ts';
import { Button, Icon, Sheet, type IconName } from '../ui.tsx';

export function Tool({ icon, danger, children, ...p }: { icon: IconName; danger?: boolean; disabled?: boolean; onClick: () => void; children: ComponentChildren }) {
  return <button type="button" class={danger ? 'danger' : ''} {...p}><Icon name={icon} /><span>{children}</span></button>;
}

export function Guide({ mode, onMode, onClose }: { mode: Mode; onMode: (m: Mode) => void; onClose: () => void }) {
  return (
    <Sheet title="Cách điều khiển" onClose={onClose}>
      <div class="pick" role="group" aria-label="Kiểu cảm ứng">
        <button type="button" aria-pressed={mode === 'pointer'} onClick={() => onMode('pointer')}>Chuột</button>
        <button type="button" aria-pressed={mode === 'touch'} onClick={() => onMode('touch')}>Cảm ứng</button>
      </div>
      <dl class="guide">{GESTURES[mode].map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <Button onClick={onClose}>Bắt đầu</Button>
    </Sheet>
  );
}

/** Full composer: see the text before sending. Suits long text and apps whose autocomplete interferes with backspaces. */
export function Compose({ onClose, onSend }: { onClose: () => void; onSend: (text: string, enter: boolean) => void }) {
  const [text, setText] = useState('');
  return (
    <Sheet title="Soạn rồi gửi" onClose={onClose}>
      <textarea class="compose" rows={4} value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label="Nội dung gửi" />
      <div class="pair">
        <Button disabled={!text} onClick={() => onSend(text.normalize('NFC'), false)}>Gửi</Button>
        <Button kind="plain" disabled={!text} onClick={() => onSend(text.normalize('NFC'), true)}>Gửi và Enter</Button>
      </div>
    </Sheet>
  );
}

/** Above the phone's keyboard: the keys it lacks, or the ready-made combinations. */
export function KeyRow({ mac, mods, combos, onCombos, onHide, onMod, onKeys }: {
  mac: boolean; mods: ReadonlyMap<Mod, 'once' | 'hold'>; combos: boolean;
  onCombos: (on: boolean) => void; onHide: () => void; onMod: (m: Mod) => void; onKeys: (codes: string[]) => void;
}) {
  return (
    // Block mousedown so that tapping the key row does not take focus from the field.
    <div class="keys" role="toolbar" aria-label="Phím bổ trợ" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" class="hide" aria-label="Cất bàn phím" onClick={onHide}><Icon name="down" size={20} /></button>
      <button type="button" class="hide" aria-label="Tổ hợp phím" aria-pressed={combos} onClick={() => onCombos(!combos)}><Icon name="command" size={20} /></button>
      <div class="row">
        {!combos && modOrder(mac).map((m) => (
          <button type="button" key={m} class="mod" aria-pressed={mods.has(m)} data-hold={mods.get(m) === 'hold'} onClick={() => onMod(m)}>{modLabel(m, mac)}</button>
        ))}
        {combos
          ? systemFirst(mac).map((k) => <button type="button" key={k.label} onClick={() => onKeys(k.codes)}>{k.label}</button>)
          : [...mainKeys, ...moreKeys(mac)].map((k) => <button type="button" key={k.code} aria-label={k.name} onClick={() => onKeys([k.code])}>{k.label}</button>)}
      </div>
    </div>
  );
}

export function ShortcutsSheet({ mac, onKeys, onClose }: { mac: boolean; onKeys: (codes: string[]) => void; onClose: () => void }) {
  return (
    <Sheet title="Phím tắt" onClose={onClose}>
      <div class="grid">
        {shortcuts(mac).map((s) => (
          <button type="button" key={s.label} onClick={() => onKeys(s.codes)}><strong>{s.label}</strong><span>{s.hint}</span></button>
        ))}
      </div>
      <p class="muted small">Tổ hợp khác: mở bàn phím, chạm {mac ? 'Command, Option' : 'Ctrl, Win'} hoặc phím bổ trợ khác rồi gõ. Chạm hai lần để giữ phím đó.</p>
    </Sheet>
  );
}

export function Stats({ stats }: { stats: LinkStats }) {
  return <p class="muted small stats">{[
    stats.width && `${stats.width} × ${stats.height}`, stats.fps !== null && `${Math.round(stats.fps)} hình/giây`,
    stats.rttMs !== null && `trễ ${stats.rttMs} ms`, stats.route && (stats.route === 'relay' ? 'qua máy chuyển tiếp' : 'nối thẳng'),
  ].filter(Boolean).join(' · ')}</p>;
}
