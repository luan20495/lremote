import { fileHint, fileProblemText, FileRefusal, transferText, type FileLink, type FileSink, type FileSource, type Transfer, type ViewerSession } from '@lremote/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { touchFirst } from '../env.js';

/** A page can only keep a file in memory until all of it is here, and phones have little. */
const MOST = touchFirst ? 200_000_000 : 1_000_000_000;

function save(file: File): void {
  // A web app on an iPhone's home screen cannot download, but it can hand the file to the system.
  if (touchFirst && navigator.canShare?.({ files: [file] })) return void navigator.share({ files: [file] }).catch(() => undefined);
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function takeFile(name: string, size: number): Promise<FileSink> {
  if (size > MOST) return Promise.reject(new FileRefusal('too-long'));
  let parts: Uint8Array<ArrayBuffer>[] = [];
  let file: File | null = null;
  return Promise.resolve({
    write: (d) => Promise.resolve(void parts.push(d)),
    finish: () => {
      // Never a type that a browser would open as a page of this site.
      file = new File(parts, name, { type: 'application/octet-stream' });
      parts = [];
      // Sharing needs a press, so on a phone the list has a button for it.
      if (!touchFirst) save(file);
      return Promise.resolve();
    },
    abort: () => { parts = []; },
    show: () => { if (file) save(file); },
  });
}

const fromFile = (f: File): FileSource => ({ name: f.name, size: f.size, read: async (at, length) => new Uint8Array(await f.slice(at, at + length).arrayBuffer()) });

export interface Files { link: FileLink | null; ready: boolean | null; list: Transfer[]; message: string; send(files: File[]): void; ask(): void }

export function useFiles(session: ViewerSession): Files {
  const [link, setLink] = useState<FileLink | null>(null);
  const [ready, setReady] = useState<boolean | null>(null);
  const [list, setList] = useState<Transfer[]>([]);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let offs: (() => void)[] = [];
    const off = session.on('files', (l) => {
      l.forgets = true;
      setLink(l);
      setReady(l.ready);
      offs = [
        l.on('ready', setReady),
        l.on('change', setList),
        l.on('answer', (a) => setMessage(a.count ? '' : a.why ? `Chưa lấy được: ${fileProblemText(a.why)}.` : 'Chưa chọn file nào.')),
      ];
    });
    return () => { off(); offs.forEach((f) => f()); };
  }, [session]);
  const send = useCallback((files: File[]) => {
    setMessage('');
    link?.send(...files.map(fromFile));
  }, [link]);
  const ask = () => {
    setMessage('Chọn file trong cửa sổ vừa mở trên màn hình máy kia, rồi bấm Gửi.');
    session.askForFiles();
  };
  return { link, ready, list, message, send, ask };
}

export function FilesPanel({ files: { link, ready, list, message, send, ask } }: { files: Files }) {
  const picker = useRef<HTMLInputElement>(null);
  const hint = fileHint(link ? ready : undefined);
  return (
    <div className="panel files" role="group" aria-label="Gửi và nhận file">
      <input ref={picker} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) send(f); }} />
      <div className="buttons">
        <button className="primary" disabled={!!hint} onClick={() => picker.current!.click()}>Gửi file</button>
        <button disabled={!!hint} onClick={ask}>Lấy file từ máy kia</button>
      </div>
      <p className="quiet">{hint || (touchFirst ? 'File gửi đi nằm trong thư mục Tải về của máy kia. File lấy về: bấm Lưu khi nhận xong.' : 'File gửi đi nằm trong thư mục Tải về của máy kia. Kéo thả vào hình cũng gửi được.')}</p>
      {message && <p role="status">{message}</p>}
      {[...list].reverse().map((t) => (
        <div key={t.key} className="transfer">
          <span className="name" title={t.name}>{t.name}</span>
          {t.state === 'done' ? <button onClick={() => link?.show(t.key)}>{t.out ? 'Mở ở máy kia' : 'Lưu'}</button> : t.state !== 'failed' && <button onClick={() => link?.cancel(t.key)}>Huỷ</button>}
          {t.state === 'moving' && <progress max={t.size || 1} value={t.size ? t.moved : 1} />}
          <span className={t.state === 'failed' ? 'bad' : 'quiet'}>{transferText(t)}</span>
        </div>
      ))}
      {list.some((t) => t.state === 'done' || t.state === 'failed') && <button className="plain" onClick={() => link?.clear()}>Xoá các dòng đã xong</button>}
    </div>
  );
}
