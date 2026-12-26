import { APP_NAME, type HostInfo, type LinkStats, type Reach, type ViewerSession } from '@lremote/core';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { desktop } from './desktop-api.js';

type Line = [name: string, value: string];
const lines = (...all: (false | null | undefined | '' | 0 | [string, string | false | null | undefined])[]): Line[] => all.filter((x): x is Line => !!x && !!x[1]);
const gb = (n: number) => `${(n / 1e9).toLocaleString('vi', { maximumFractionDigits: 2 })} GB`;
const mbs = (kbps: number) => `${(kbps / 1000).toFixed(1)} Mb/s`;
const NETWORK = { lan: 'Cùng mạng', internet: 'Internet, nối thẳng', relay: 'Internet, qua máy chủ' };
const codec = (s: LinkStats) => s.codec && `${s.codec}${s.hardware ? ' phần cứng' : s.hardware === false ? ' phần mềm' : ''}`;
// One picture of the panel has to be enough to see why two machines do not connect directly.
/** The other machine says this one, and people send the copy on. */
const plain = (v: string | null) => v && v.replace(/[^\w .,()/+-]/g, '').slice(0, 60);
const reach = (r: Reach) => `${{ open: 'không qua router', steady: 'router giữ cổng', shifting: 'router đổi cổng liên tục', none: 'không ra được bằng UDP' }[r.udp]}, IPv6 ${r.ipv6 ? 'có' : 'không'}`;

const short = (s: LinkStats) => [
  s.pace !== 'full' && 'Đang nghỉ, chạm vào là chạy lại',
  s.network && NETWORK[s.network],
  s.fps != null && `${Math.round(s.fps)} fps`,
  s.rttMs != null && `mạng ${s.rttMs} ms`,
  s.latencyMs != null && `trễ khoảng ${Math.round(s.latencyMs)} ms`,
  s.kbps != null && mbs(s.kbps),
  codec(s),
].filter(Boolean).join(' · ');

/** What the panel shows. Figures only: no names, addresses or accounts, because people send this to others. */
export function groups(s: LinkStats, asksRouter = true): [title: string, lines: Line[]][] {
  const all: [string, Line[]][] = [
    ['Đường đi', lines(
      s.network && ['Đường', NETWORK[s.network]],
      s.relayProtocol && ['Tới trạm chuyển tiếp', s.relayProtocol.toUpperCase()],
      s.network === 'relay' && s.reach && ['Chưa nối thẳng được, máy này', reach(s.reach.mine)],
      s.network === 'relay' && s.reach && ['Chưa nối thẳng được, máy kia', reach(s.reach.theirs)],
      s.network === 'relay' && !asksRouter && ['Có thể thử', 'bật “Nhờ router mở đường” trong Cài đặt'],
      s.rttMs != null && ['Đi và về', `${s.rttMs} ms`],
      s.rttMinute && ['Trong một phút qua', `thấp nhất ${Math.round(s.rttMinute[0])}, thường ${Math.round(s.rttMinute[1])}, cao nhất ${Math.round(s.rttMinute[2])} ms`],
      s.loss != null && ['Mất gói', `${(s.loss * 100).toFixed(1)}%`],
      s.resent != null && ['Gửi lại', `${Math.round(s.resent * 100)}%`],
      s.roomKbps != null && ['Mạng chở được khoảng', mbs(s.roomKbps)],
    )],
    ['Hình', lines(
      s.pace !== 'full' && ['Lúc này', 'đang nghỉ, chạm vào là chạy lại'],
      s.fps != null && ['Số hình mỗi giây', String(Math.round(s.fps))],
      s.width && ['Cỡ hình', `${s.width}×${s.height}`],
      s.shrunk > 1 ? ['Giảm nét', `${s.shrunk} lần, vì mạng yếu`] : s.limitedBy === 'bandwidth' && ['Giới hạn bởi', 'mạng'],
      s.limitedBy === 'cpu' && ['Giới hạn bởi', 'máy kia đang bận'],
      s.quantiser != null && ['Độ thô', `${s.quantiser}/51`],
      s.kbPerPicture != null && ['Mỗi hình', `${s.kbPerPicture} KB`],
      s.keyFrames != null && ['Hình khoá trong một giây', String(s.keyFrames)],
      ['Mã hoá', codec(s)],
      ['Bộ mã hoá', plain(s.encoder)],
    )],
    ['Độ trễ', lines(
      s.latencyMs != null && ['Trễ khoảng', `${Math.round(s.latencyMs)} ms`],
      s.encodeMs != null && ['Máy kia mã hoá', `${s.encodeMs} ms`],
      s.receiveMs != null && ['Máy này nhận và giải mã', `${s.receiveMs} ms`],
    )],
    ['Dung lượng', lines(
      s.kbps != null && ['Lúc này', mbs(s.kbps)],
      s.total && ['Phiên này', gb(s.total.bytes)],
      s.total && ['Mỗi giờ khoảng', gb(s.total.perHour)],
    )],
  ];
  return all.filter(([, l]) => l.length);
}

/** Listens for itself: new figures come every second, and only this line has to be drawn again for them. */
export function Numbers({ session, info, onClose }: { session: ViewerSession; info: HostInfo | null; onClose: () => void }) {
  const [stats, setStats] = useState<LinkStats | null>(session.lastStats);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asksRouter, setAsksRouter] = useState(true);
  useEffect(() => { if (open) void desktop.status().then((s) => setAsksRouter(s.settings.door)); }, [open]);
  useEffect(() => { setStats(session.lastStats); return session.on('stats', setStats); }, [session]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(t);
  }, [copied]);
  if (!stats) return null;
  const all = groups(stats, asksRouter);
  const copy = async () => {
    const { version } = await desktop.info();
    const system = (p: string) => (p === 'mac' ? 'Mac' : p === 'windows' ? 'Windows' : p === 'linux' ? 'Linux' : 'không rõ');
    const head = `${APP_NAME} ${version}, ${new Date().toLocaleString('vi')}, máy kia là ${system(info?.platform ?? '?')}`;
    await desktop.writeClipboard([head, ...all.flatMap(([title, l]) => ['', title, ...l.map(([n, v]) => `- ${n}: ${v}`)])].join('\n'));
    setCopied(true);
  };
  const close = () => { setOpen(false); onClose(); };
  return (
    <>
      {stats.shrunk > 1 && <span className="weak" title="Mạng lúc này không chở kịp cả độ nét lẫn độ mượt, nên hình tạm nhỏ lại và phóng lên. Màn hình yên khoảng hai giây là nét lại. Muốn luôn nét, chọn Nét chữ; khi đó hình có thể giật hơn.">Đang giảm nét vì mạng yếu</span>}
      <button className="stats" aria-expanded={open} title="Bấm để xem chi tiết" onClick={() => (open ? close() : setOpen(true))}>{short(stats)}</button>
      {/* Outside the toolbar, which cuts off whatever is larger than itself. */}
      {open && createPortal(
        <div className="numbers" role="dialog" aria-label="Chi tiết kết nối" onKeyDown={(e) => { if (e.key === 'Escape') close(); e.stopPropagation(); }}>
          <div className="row"><b className="grow">Chi tiết kết nối</b><button autoFocus onClick={() => void copy()}>{copied ? 'Đã chép' : 'Chép'}</button><button onClick={close}>Đóng</button></div>
          {all.map(([title, l]) => (
            <section key={title}>
              <h3>{title}</h3>
              <dl>{l.map(([n, v]) => <div key={n}><dt>{n}</dt><dd>{v}</dd></div>)}</dl>
            </section>
          ))}
        </div>, document.body)}
    </>
  );
}
