/** Lets this machine ask its router for a way in when two machines find no direct route. Off until someone presses it. */
import { APP_NAME } from '@lremote/core';
import { useState } from 'react';
import { desktop, type Status } from '../desktop-api.js';
import { errorText } from './common.js';

export function DoorSetting({ s: { door, settings, controlledBy } }: { s: Status }) {
  const [error, setError] = useState('');
  const said = {
    'off': '', 'looking': 'Đang hỏi router…',
    'no-router': 'Máy này không đi qua router ở nhà, hoặc đang bật VPN, nên không có gì để nhờ.',
    'silent': 'Router này không trả lời. Có thể router tắt sẵn mục UPnP hoặc NAT-PMP. Phiên điều khiển vẫn chạy qua máy chủ như cũ.',
    'shared': 'Nhà mạng hoặc một router khác đứng trước router này, nên mở cổng ở đây không giúp được. Phiên điều khiển vẫn chạy qua máy chủ như cũ.',
    'ready': 'Router này đồng ý mở đường khi cần.',
  }[door.is];
  return (
    <label className="check">
      <input type="checkbox" checked={settings.door} disabled={!!controlledBy && !settings.door} onChange={(e) => { setError(''); desktop.door(e.target.checked).catch((x) => setError(errorText(x))); }} />
      <span>Nhờ router mở đường để hai máy nối thẳng<br />
        <span className="muted small">Chỉ khi phiên điều khiển phải đi vòng qua máy chủ, {APP_NAME} mới xin router một cổng cho riêng phiên đó, và trả lại khi hết phiên. Không phải vào router chỉnh gì.</span>
        {settings.door && said && <><br /><span className={['silent', 'shared', 'no-router'].includes(door.is) ? 'caution small' : 'muted small'} role="status">{said}</span></>}
        {error && <><br /><span className="bad" role="alert">{error}</span></>}
      </span>
    </label>
  );
}
