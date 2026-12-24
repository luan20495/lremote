export {};
const api = (window as unknown as { lremote: { stop(): void } }).lremote;
const root = document.getElementById('root')!;
root.innerHTML = '<i></i><span></span><button>Ngắt</button>';
root.querySelector('span')!.textContent = `${new URLSearchParams(location.search).get('name')} đang điều khiển máy này`;
root.querySelector('button')!.onclick = () => api.stop();
