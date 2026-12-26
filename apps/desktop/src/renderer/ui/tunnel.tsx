/** Whether this app keeps the way in from the internet open by itself, in place of a command window. */
import { APP_NAME } from '@lremote/core';
import { useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { errorText } from './common.js';

const WHY = {
  port: 'Tệp cấu hình chưa dẫn tới cổng 8788, hoặc có dòng dẫn tới cổng 8787. Qua cổng 8787 thì máy chủ tưởng người ở internet là người trong nhà. Sửa dòng service rồi thử lại.',
  key: 'Không thấy tệp .json ghi ở dòng credentials-file.',
  more: 'Tệp cấu hình có mục khác ngoài trang web, nên LRemote không tự chạy. Chỉ để các dòng như trong hướng dẫn, hoặc tiếp tục chạy bằng cửa sổ lệnh.',
  unread: 'Không đọc được dòng tunnel hoặc service trong tệp cấu hình.',
};

export function TunnelSetting({ s: { tunnel: t, settings, controlledBy } }: { s: Status }) {
  const [error, setError] = useState('');
  const go = (on: boolean) => { setError(''); desktop.tunnel(on).catch((e) => setError(errorText(e))); };
  const on = settings.tunnel;
  const state = {
    'off': 'đang tắt', 'no-program': on ? 'chưa chạy' : 'đang tắt', 'no-config': on ? 'chưa chạy' : 'đang tắt', 'wrong-config': on ? 'chưa chạy' : 'đang tắt',
    'asleep': 'đợi máy chủ', 'starting': 'đang nối…', 'up': 'đang chạy', 'retrying': 'mất đường, đang nối lại',
  }[t.is];
  const choose = <button disabled={!!controlledBy} onClick={() => void desktop.tunnelConfig()}>Chọn tệp cấu hình</button>;
  return (
    <div className="service">
      <p><b>Đường vào từ internet</b>: {state}{t.name && t.is === 'up' ? <>, tại <span className="code">https://{t.name}</span></> : ''}</p>
      {t.is === 'no-program' ? <p className="muted small">Muốn {APP_NAME} tự giữ đường này thì cài công cụ của Cloudflare trước, theo bước 4 trong hướng dẫn dùng qua internet.</p>
        : t.is === 'no-config' ? <p className="muted small">Không thấy tệp cấu hình đường hầm ở <span className="code">{t.config}</span>.</p>
        : t.is === 'wrong-config' ? <p className="caution">{WHY[t.why!]}</p>
        : <p className="muted small">{on ? `Đường này mở khi ${APP_NAME} chạy và tắt khi thoát ở khay. Không cần mở cửa sổ lệnh nữa.` : `Đã thấy đường hầm Cloudflare trên máy này. Bật thì ${APP_NAME} tự chạy nó, không cần cửa sổ lệnh. Đang có cửa sổ lệnh chạy nó thì đóng lại sau khi bật.`}</p>}
      <div className="row wrap">
        {on ? <button onClick={() => go(false)}>Tắt</button> : t.is === 'off' && <button disabled={!!controlledBy} onClick={() => go(true)}>Để {APP_NAME} tự chạy</button>}
        {(t.is === 'no-config' || t.is === 'wrong-config') && choose}
      </div>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}
