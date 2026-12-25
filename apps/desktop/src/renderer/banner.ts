export {};
const api = (window as unknown as { lremote: { stop(): void; onSmall(fn: (small: boolean) => void): void; onNames(fn: (names: string) => void): void } }).lremote;
const root = document.getElementById('root')!;
root.innerHTML = '<i></i><span></span><button>Ngắt</button>';
const show = (names: string | null) => (root.querySelector('span')!.textContent = `${names} đang điều khiển máy này`);
show(new URLSearchParams(location.search).get('name'));
api.onNames(show);
api.onSmall((small) => document.body.classList.toggle('small', small));
root.querySelector('button')!.onclick = () => api.stop();
