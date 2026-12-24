export {};
const q = new URLSearchParams(location.search);
const api = (window as unknown as { lremote: { answer(y: boolean): void } }).lremote;
const root = document.getElementById('root')!;
root.innerHTML = `
  <h1></h1>
  <p>Thiết bị này sẽ xem được màn hình và dùng được chuột, bàn phím của máy.</p>
  <p class="code">Mã thiết bị <b></b></p>
  <div class="row"><button id="no">Từ chối (<span>30</span>)</button><button id="yes" class="primary" disabled>Cho phép</button></div>`;
root.querySelector('h1')!.textContent = `${q.get('name')} muốn điều khiển máy này`;
root.querySelector('b')!.textContent = q.get('code');
const yes = root.querySelector<HTMLButtonElement>('#yes')!;
yes.onclick = () => api.answer(true);
root.querySelector<HTMLButtonElement>('#no')!.onclick = () => api.answer(false);
// Not clickable right after it appears, so a click already under way does not land on it.
setTimeout(() => (yes.disabled = false), 700);
let left = 30;
setInterval(() => (root.querySelector('span')!.textContent = String(Math.max(0, --left))), 1000);
