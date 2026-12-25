import { fileHint, fileProblemText, transferText, type FileLink, type FileSource, type Transfer, type ViewerSession } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';

const fromFile = (f: File): FileSource => ({ name: f.name, size: f.size, read: async (at, length) => new Uint8Array(await f.slice(at, at + length).arrayBuffer()) });

export interface Files {
  link: FileLink | null;
  ready: boolean | null;
  list: Transfer[];
  /** Says something about the last ask or drop. */
  message: string;
  send(files: File[]): void;
  ask(): void;
}

/** Follows the way for files of the session, and takes files that are dropped on the window. */
export function useFiles(session: ViewerSession | null, on: boolean, show: () => void): Files & { over: boolean } {
  const [link, setLink] = useState<FileLink | null>(null);
  const [ready, setReady] = useState<boolean | null>(null);
  const [list, setList] = useState<Transfer[]>([]);
  const [message, setMessage] = useState('');
  const [over, setOver] = useState(false);
  const shown = useRef(show);
  shown.current = show;
  useEffect(() => {
    setLink(null);
    setReady(null);
    if (!session) return;
    let offs: (() => void)[] = [];
    const follow = (l: FileLink) => {
      offs.forEach((f) => f());
      setLink(l);
      setReady(l.ready);
      offs = [
        l.on('ready', setReady),
        l.on('change', setList),
        l.on('answer', (a) => setMessage(a.count ? '' : a.why ? `Chưa lấy được: ${fileProblemText(a.why)}.` : 'Chưa chọn file nào.')),
      ];
    };
    if (session.files) follow(session.files);
    const off = session.on('files', follow);
    return () => { off(); offs.forEach((f) => f()); };
  }, [session]);
  const send = useCallback((files: File[]) => {
    shown.current();
    if (!link?.ready) return setMessage(fileHint(link?.ready));
    setMessage('');
    link.send(...files.map(fromFile));
  }, [link]);
  useEffect(() => {
    if (!on) return;
    const holds = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const drag = (e: DragEvent) => {
      if (!holds(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      setOver(true);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setOver(false);
    const drop = (e: DragEvent) => {
      if (!holds(e)) return;
      e.preventDefault();
      setOver(false);
      const items = [...e.dataTransfer!.items];
      const isFolder = (i: DataTransferItem) => i.webkitGetAsEntry()?.isDirectory === true;
      const folders = items.some(isFolder);
      const files = items.filter((i) => !isFolder(i)).flatMap((i) => i.getAsFile() ?? []);
      if (files.length) send(files);
      if (!folders) return;
      shown.current();
      setMessage('Chưa gửi được cả thư mục. Nén lại thành một file rồi gửi.');
    };
    addEventListener('dragover', drag);
    addEventListener('dragleave', leave);
    addEventListener('drop', drop);
    return () => { removeEventListener('dragover', drag); removeEventListener('dragleave', leave); removeEventListener('drop', drop); };
  }, [on, send]);
  const ask = () => {
    if (!link?.ready || !session) return setMessage(fileHint(link?.ready));
    setMessage('Chọn file trong cửa sổ vừa mở trên màn hình máy kia, rồi bấm Gửi.');
    session.askForFiles();
  };
  return { link, ready, list, message, send, ask, over };
}

export function FilesPanel({ files: { link, ready, list, message, send, ask }, onClose }: { files: Files; onClose: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const hint = fileHint(link ? ready : undefined);
  const over = list.some((t) => t.state === 'done' || t.state === 'failed');
  return (
    <div className="files" role="dialog" aria-label="Gửi và nhận file">
      <div className="row"><b className="grow">Gửi và nhận file</b><button aria-label="Đóng" onClick={onClose}>✕</button></div>
      <input ref={picker} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) send(f); }} />
      <div className="row"><button className="primary" disabled={!!hint} onClick={() => picker.current!.click()}>Gửi file từ máy này…</button><button disabled={!!hint} onClick={ask}>Lấy file từ máy kia…</button></div>
      <p className="muted small">{hint || 'Kéo thả file vào cửa sổ này cũng gửi được. File nhận về nằm trong thư mục Tải về của máy nhận.'}</p>
      {message && <p className="small" role="status">{message}</p>}
      <div className="list">{[...list].reverse().map((t) => (
        <div key={t.key} className="transfer">
          <div className="row"><span className="grow name" title={t.name}>{t.out ? '↑' : '↓'} {t.name}</span>
            {t.state === 'done' ? <button onClick={() => link?.show(t.key)}>{t.out ? 'Mở ở máy kia' : 'Mở thư mục'}</button>
              : t.state !== 'failed' && <button onClick={() => link?.cancel(t.key)}>Huỷ</button>}</div>
          {t.state === 'moving' && <progress max={t.size || 1} value={t.size ? t.moved : 1} />}
          <div className={`small ${t.state === 'failed' ? 'bad' : 'muted'}`}>{transferText(t)}</div>
        </div>))}</div>
      {over && <button className="link" onClick={() => link?.clear()}>Xoá các dòng đã xong</button>}
    </div>
  );
}
