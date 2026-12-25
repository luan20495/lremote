/**
 * The picture for desktop.bench.mjs: scrolling text, which is hard to compress, and a square that turns yellow while
 * the left button is down. A separate app, so that its own CPU use is not counted as LRemote's.
 */
import { app, BrowserWindow, screen } from 'electron';

const page = `<body style="margin:0;overflow:hidden;background:#0f172a"><canvas id="c" style="display:block"></canvas><script>
const c = document.getElementById('c'), g = c.getContext('2d', { alpha: false });
let down = false, still = false, drawn = 0;
const size = () => { c.width = innerWidth; c.height = innerHeight; };
addEventListener('resize', size); size();
const down1 = (on) => (e) => { e.preventDefault(); down = on; };
addEventListener('mousedown', down1(true)); addEventListener('mouseup', down1(false));
const draw = (now) => {
  const { width: w, height: h } = c;
  if (!still) {
    const at = now / 4, top = at % 20, first = Math.floor(at / 20);
    g.fillStyle = '#0f172a'; g.fillRect(0, 0, w * 0.7, h);
    g.fillStyle = '#e2e8f0'; g.font = '15px monospace';
    for (let y = 0; y * 20 < h + 20; y++) g.fillText(((first + y) * 2654435761 % 4294967296).toString(36).repeat(16).slice(0, w * 0.7 / 9), 10, y * 20 - top);
  }
  g.fillStyle = down ? '#facc15' : '#1d4ed8'; g.fillRect(w * 0.75, h * 0.25, w * 0.2, h * 0.5);
  drawn++;
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);
</script>`;
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
void app.whenReady().then(() => {
  const win = new BrowserWindow({ ...screen.getPrimaryDisplay().bounds, frame: false, webPreferences: { backgroundThrottling: false } });
  void win.loadURL(`data:text/html,${encodeURIComponent(page)}`);
});
