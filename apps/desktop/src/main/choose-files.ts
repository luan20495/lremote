import { app, BrowserWindow, dialog, screen } from 'electron';

let open = false;

/**
 * Lets a person choose files on this screen, which may be someone who sees it from afar. null: a window is open already.
 * On Windows a dialog of a program that is not in front opens behind the others, so it belongs to a window that is always on top.
 */
export async function chooseFiles(displayId: string | undefined, to: string): Promise<string[] | null> {
  if (open) return null;
  const test = !app.isPackaged && process.env['LREMOTE_CHOOSE'];
  if (test) return test.split('|');
  open = true;
  let owner: BrowserWindow | null = null;
  try {
    const o: Electron.OpenDialogOptions = { title: `Chọn file để gửi sang ${to}`, buttonLabel: 'Gửi', properties: ['openFile', 'multiSelections', 'dontAddToRecent'] };
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
      return (await dialog.showOpenDialog({ ...o, message: o.title! })).filePaths;
    }
    const { workArea: a } = screen.getAllDisplays().find((d) => String(d.id) === displayId) ?? screen.getPrimaryDisplay();
    owner = new BrowserWindow({ x: a.x + (a.width >> 1), y: a.y + (a.height >> 1), width: 1, height: 1, frame: false, transparent: true, skipTaskbar: true, alwaysOnTop: true, show: false });
    owner.setAlwaysOnTop(true, 'screen-saver');
    owner.show();
    return (await dialog.showOpenDialog(owner, o)).filePaths;
  } finally {
    open = false;
    owner?.destroy();
  }
}
