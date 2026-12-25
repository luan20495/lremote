/*
 * The hands, `LRemoteInput.exe input-press`: presses keys and buttons, and works on the secure desktop.
 *
 * Windows keeps the sign-in screen, the lock screen and its administrator prompts on a desktop of their own, "Winlogon",
 * which only LocalSystem may use. So this process is LocalSystem, without the privileges it does not need. It listens to
 * nobody but the gatekeeper, check.c, over a pipe that the service made. It knows five short messages, and none of them
 * starts a program, names a file or reaches the network.
 *
 * On the ordinary desktop the app itself takes the pictures and shows the red sign. On the secure one it cannot, so this
 * process does both. Without the sign there is no picture and no input there.
 */
#include "input.h"

struct link {
  /* `stopped`: the person at the machine pressed the sign. `fresh`: the next picture is a whole one. */
  BOOL open, want, fresh, stopped, untold;
  WCHAR viewer[81];
  /* Events travel on two channels, and moves may arrive late. Each number counts once. */
  UINT32 last, last_ordered;
  LONG x, y, width, height;
  BYTE keys[512], buttons[5]; /* a key: 0 up, 1 down, or ASIDE */
  ULONGLONG used;             /* when the last event came */
  int rest_x, rest_y, rest_zoom;
};
static struct link links[LINKS];
static CRITICAL_SECTION using;
static HANDLE back;
static CRITICAL_SECTION telling;

static void tell(BYTE kind, struct link *l, const void *body, DWORD size) {
  BOOL ok;
  EnterCriticalSection(&telling);
  ok = pass(back, kind, (BYTE)(l - links), body, size);
  LeaveCriticalSection(&telling);
  /* The gatekeeper is gone. input_press() notices too, lets go of every key and ends the program. */
  if (!ok) ExitThread(NO_PARTNER);
}

/* ---- Which desktop ---- */

/* The one that gets the input now. */
static HDESK in_use(WCHAR name[64]) {
  DWORD n;
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_ALL);
  name[0] = 0;
  if (d) GetUserObjectInformationW(d, UOI_NAME, name, 64 * sizeof(WCHAR), &n);
  return d;
}
static BOOL is_secure(const WCHAR *name) { return name[0] && lstrcmpiW(name, L"Default"); }

static void let_go(struct link *l);

/* Moves the thread that presses. What was held down on the other desktop is let go of here, or it would stay down. */
static WCHAR standing[64] = L"Default";
static BOOL follow(void) {
  static HDESK held;
  WCHAR name[64];
  HDESK d = in_use(name);
  int k;
  if (!d || !lstrcmpiW(name, standing) || !SetThreadDesktop(d)) { if (d) CloseDesktop(d); return FALSE; }
  if (held) CloseDesktop(held);
  held = d;
  lstrcpyW(standing, name);
  for (k = 0; k < LINKS; k++) let_go(&links[k]);
  return TRUE;
}

/* ---- Pressing ---- */

static void put_mouse(INPUT *i, LONG x, LONG y, DWORD data, DWORD flags) {
  memset(i, 0, sizeof *i);
  i->type = INPUT_MOUSE;
  i->mi.dx = x; i->mi.dy = y; i->mi.mouseData = data; i->mi.dwFlags = flags;
}
static void put_key(INPUT *i, WORD scan, BOOL down) {
  memset(i, 0, sizeof *i);
  i->type = INPUT_KEYBOARD;
  i->ki.dwFlags = down ? 0 : KEYEVENTF_KEYUP;
  /* Pause sends three bytes that one scan code cannot express, so name the key instead. */
  if (scan == 0xE11D) { i->ki.wVk = VK_PAUSE; i->ki.wScan = 0x45; return; }
  i->ki.wScan = scan & 0xFF;
  i->ki.dwFlags |= KEYEVENTF_SCANCODE | (scan > 0xFF ? KEYEVENTF_EXTENDEDKEY : 0);
}
static void put_unit(INPUT *i, WCHAR unit, BOOL down) {
  memset(i, 0, sizeof *i);
  i->type = INPUT_KEYBOARD;
  i->ki.wScan = unit;
  i->ki.dwFlags = KEYEVENTF_UNICODE | (down ? 0 : KEYEVENTF_KEYUP);
}
/* Refused when Windows has just moved to another desktop. Then this one is lost: over there the sign may not show yet. */
static BOOL press(int n, INPUT *i) {
  if (!n || SendInput((UINT)n, i, sizeof *i)) return TRUE;
  follow();
  return FALSE;
}

/* Physical pixel on the whole desktop to the 0..65535 that SendInput needs, rounded to land on that very pixel. */
static LONG absolute(LONG p, int origin, int size) {
  LONGLONG v = ((LONGLONG)p - GetSystemMetrics(origin)) * 65536, d = max(1, GetSystemMetrics(size));
  return (LONG)(v <= 0 ? 0 : (v + d - 1) / d);
}
static void put_move(struct link *l, INPUT *i, UINT16 x, UINT16 y) {
  LONG px = l->x + (LONG)(((LONGLONG)x * max(0, l->width - 1) + 32767) / 65535), py = l->y + (LONG)(((LONGLONG)y * max(0, l->height - 1) + 32767) / 65535);
  put_mouse(i, absolute(px, SM_XVIRTUALSCREEN, SM_CXVIRTUALSCREEN), absolute(py, SM_YVIRTUALSCREEN, SM_CYVIRTUALSCREEN), 0,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
}
static void put_button(INPUT *i, int b, BOOL down) {
  static const DWORD press_and_release[5][2] = {
    { MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP }, { MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP }, { MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP },
    { MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP }, { MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP } };
  /* SendInput presses the physical button, so swap it back if the person switched the two buttons. */
  if ((b == 0 || b == 2) && GetSystemMetrics(SM_SWAPBUTTON)) b = 2 - b;
  put_mouse(i, 0, 0, b == 3 ? XBUTTON1 : b == 4 ? XBUTTON2 : 0, press_and_release[b][down ? 0 : 1]);
}
/* Thousandths of a pixel, where 100 pixels are one step, to units of 120 a step. What does not make a whole unit waits. */
static int units(int *rest, INT32 thousandths, BOOL step) {
  LONGLONG v;
  int whole;
  if (step) *rest = 0;
  v = (LONGLONG)thousandths * 12 + *rest;
  whole = (int)(v / 10000);
  *rest = (int)(v - (LONGLONG)whole * 10000);
  return whole;
}
/* The place of a key in `keys`; -1 for what is no key. */
static int place(WORD scan) {
  if (scan == 0xE11D) return 511;
  if (scan > 0 && scan < 0x80) return scan;
  return scan > 0xE000 && scan < 0xE080 ? scan - 0xE000 + 256 : -1;
}
static WORD scan_at(int place) { return place == 511 ? 0xE11D : place < 256 ? (WORD)place : (WORD)(place - 256 + 0xE000); }

#define ASIDE 2
static void let_go_buttons(struct link *l) {
  INPUT i;
  int k;
  for (k = 0; k < 5; k++) if (l->buttons[k]) { put_button(&i, k, FALSE); press(1, &i); }
  memset(l->buttons, 0, sizeof l->buttons);
}
static void let_go(struct link *l) {
  INPUT i;
  int k;
  for (k = 0; k < 512; k++) if (l->keys[k] == 1) { put_key(&i, scan_at(k), FALSE); press(1, &i); }
  memset(l->keys, 0, sizeof l->keys);
  let_go_buttons(l);
}

/* ---- Several devices, one pointer and one keyboard ---- */

/*
 * The same rules as in the app, see Crew in src/main/input/types.ts: nobody disturbs a drag of someone else, and Shift,
 * Ctrl, Alt and the Windows key count only for the device that holds them.
 */
static struct link *turn;
#define DRAG_MS 3000

static BOOL dragging(const struct link *l) {
  int k;
  for (k = 0; k < 5; k++) if (l->buttons[k]) return TRUE;
  return FALSE;
}
/* Takes the held modifiers of a device off the keyboard, or puts them back. */
static void modifiers(struct link *l, BYTE from, BYTE to) {
  static const int all[] = { 0x2A, 0x36, 0x1D, 0x38, 256 + 0x1D, 256 + 0x38, 256 + 0x5B, 256 + 0x5C };
  INPUT i;
  int k;
  for (k = 0; k < 8; k++) if (l->keys[all[k]] == from) {
    l->keys[all[k]] = to;
    put_key(&i, scan_at(all[k]), to == 1);
    press(1, &i);
  }
}
/* Whether this device may do this now. */
static BOOL take(struct link *l, const BYTE *e, DWORD size) {
  int k;
  if (e[0] == 'r') return TRUE;
  if (e[0] != 'k' && e[0] != 'x') {
    for (k = 0; k < LINKS; k++) if (&links[k] != l && dragging(&links[k])) {
      if (GetTickCount64() - links[k].used < DRAG_MS) return FALSE;
      let_go_buttons(&links[k]);
    }
  }
  l->used = GetTickCount64();
  if (e[0] != 'm' && turn != l) {
    if (turn) modifiers(turn, 1, ASIDE);
    turn = l;
    /* About to go up anyway, so do not press it again. */
    if (e[0] == 'k' && size == 4 && !e[3] && (k = place(u16(e + 1))) >= 0 && l->keys[k] == ASIDE) l->keys[k] = 0;
    modifiers(l, ASIDE, 1);
  }
  return TRUE;
}

static void type_text(const BYTE *text, DWORD count) {
  INPUT i[4];
  DWORD k;
  BOOL ok = TRUE;
  for (k = 0; ok && k < count; k++) {
    WCHAR c = u16(text + k * 2), next = k + 1 < count ? u16(text + k * 2 + 2) : 0;
    if (c == L'\r') { if (next == L'\n') continue; c = L'\n'; }
    if (c == L'\n' || c == L'\t') { put_key(&i[0], c == L'\n' ? 0x1C : 0x0F, TRUE); put_key(&i[1], c == L'\n' ? 0x1C : 0x0F, FALSE); ok = press(2, i); }
    /* Characters such as emoji are two halves that belong together. */
    else if (c >= 0xD800 && c < 0xDC00 && next >= 0xDC00 && next < 0xE000) {
      put_unit(&i[0], c, TRUE); put_unit(&i[1], next, TRUE); put_unit(&i[2], c, FALSE); put_unit(&i[3], next, FALSE);
      ok = press(4, i);
      k++;
    } else { put_unit(&i[0], c, TRUE); put_unit(&i[1], c, FALSE); ok = press(2, i); }
  }
}

static void apply(struct link *l, UINT32 n, const BYTE *e, DWORD size) {
  INPUT i[3];
  int at, by;
  if (!size) return;
  if (e[0] == 'm') {
    if (size != 5 || n <= l->last) return;
    l->last = n;
    if (!take(l, e, size)) return;
    put_move(l, &i[0], u16(e + 1), u16(e + 3));
    press(1, i);
    return;
  }
  if (n <= l->last_ordered) return;
  l->last_ordered = n;
  l->last = max(l->last, n);
  if (!take(l, e, size)) return;
  switch (e[0]) {
    case 'b':
      if (size != 7 || e[1] > 4 || e[2] > 1 || l->buttons[e[1]] == e[2]) return;
      l->buttons[e[1]] = e[2];
      put_move(l, &i[0], u16(e + 3), u16(e + 5));
      put_button(&i[1], e[1], e[2]);
      press(2, i);
      return;
    case 'w':
      if (size != 10) return;
      at = 0;
      if ((by = -units(&l->rest_y, (INT32)u32(e + 5), e[9]))) put_mouse(&i[at++], 0, 0, (DWORD)by, MOUSEEVENTF_WHEEL);
      if ((by = units(&l->rest_x, (INT32)u32(e + 1), e[9]))) put_mouse(&i[at++], 0, 0, (DWORD)by, MOUSEEVENTF_HWHEEL);
      press(at, i);
      return;
    case 'z':
      /* Windows itself turns a pinch on a touchpad into the wheel with Ctrl for programs without touch support. */
      if (size != 5 || !(by = -units(&l->rest_zoom, (INT32)u32(e + 1) * 10, FALSE))) return;
      put_key(&i[0], 0x1D, TRUE);
      put_mouse(&i[1], 0, 0, (DWORD)by, MOUSEEVENTF_WHEEL);
      put_key(&i[2], 0x1D, FALSE);
      if (l->keys[0x1D] || l->keys[256 + 0x1D]) press(1, &i[1]); else press(3, i);
      return;
    case 'k':
      if (size != 4 || e[3] > 1 || (at = place(u16(e + 1))) < 0 || (!e[3] && !l->keys[at])) return;
      l->keys[at] = e[3];
      put_key(&i[0], u16(e + 1), e[3]);
      press(1, i);
      return;
    case 'x':
      if (size % 2) type_text(e + 1, (size - 1) / 2);
      return;
    case 'r':
      let_go(l);
  }
}

/* ---- The secure desktop ---- */

/* The window of the red sign, once it can be seen, and the desktop it is on. */
static HWND sign;
static WCHAR sign_place[64];
static HANDLE sign_thread;
/* Written by the thread that watches, inside `using`. */
static WCHAR sign_text[400];

static LRESULT CALLBACK on_sign(HWND w, UINT m, WPARAM p, LPARAM l) {
  if (m == WM_LBUTTONUP) {
    int k;
    /* Here and now, whatever the app does with the message. */
    EnterCriticalSection(&using);
    for (k = 0; k < LINKS; k++) { let_go(&links[k]); links[k].stopped = TRUE; }
    LeaveCriticalSection(&using);
    for (k = 0; k < LINKS; k++) if (links[k].open) tell(STOP, &links[k], NULL, 0);
    return 0;
  }
  if (m == WM_DESTROY) { PostQuitMessage(0); return 0; }
  if (m == WM_PAINT) {
    PAINTSTRUCT ps;
    RECT r;
    HDC dc = BeginPaint(w, &ps);
    HFONT f = CreateFontW(-MulDiv(12, GetDeviceCaps(dc, LOGPIXELSY), 72), 0, 0, 0, FW_SEMIBOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
    HGDIOBJ was = SelectObject(dc, f);
    GetClientRect(w, &r);
    SetTextColor(dc, RGB(255, 255, 255));
    SetBkMode(dc, TRANSPARENT);
    EnterCriticalSection(&using);
    DrawTextW(dc, sign_text, -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
    LeaveCriticalSection(&using);
    SelectObject(dc, was);
    DeleteObject(f);
    EndPaint(w, &ps);
    return 0;
  }
  return DefWindowProcW(w, m, p, l);
}

static DWORD WINAPI show_sign(void *desktop) {
  static HBRUSH red;
  WNDCLASSW c = { .lpfnWndProc = on_sign, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"LRemoteSign" };
  MSG m;
  HWND w;
  int dpi, width, height;
  if (!SetThreadDesktop(desktop)) return 1;
  c.hCursor = LoadCursorW(NULL, (WCHAR *)IDC_HAND);
  if (!red) red = CreateSolidBrush(RGB(179, 38, 30));
  c.hbrBackground = red;
  RegisterClassW(&c);
  dpi = (int)GetDpiForSystem();
  width = min(MulDiv(760, dpi, 96), GetSystemMetrics(SM_CXSCREEN)); height = MulDiv(34, dpi, 96);
  w = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, c.lpszClassName, L"LRemote", WS_POPUP,
                      (GetSystemMetrics(SM_CXSCREEN) - width) / 2, 0, width, height, NULL, NULL, c.hInstance, NULL);
  if (!w) return 1;
  ShowWindow(w, SW_SHOWNOACTIVATE);
  UpdateWindow(w);
  sign = w;
  while (GetMessageW(&m, NULL, 0, 0) > 0) DispatchMessageW(&m);
  sign = NULL;
  return 0;
}
static void hide_sign(void) {
  if (!sign_thread) return;
  if (sign) PostMessageW(sign, WM_CLOSE, 0, 0);
  WaitForSingleObject(sign_thread, 2000);
  CloseHandle(sign_thread);
  sign_thread = NULL;
  sign = NULL;
}
/* Also puts it back on top if something covers it. */
static BOOL signed_there(void) {
  HWND w = sign;
  if (!w || !IsWindowVisible(w)) return FALSE;
  if (GetWindow(w, GW_HWNDPREV)) SetWindowPos(w, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
  return TRUE;
}

/* Everyone who controls this machine, as listNames() in src/main/names.ts words it. TRUE if that changed. */
static BOOL word_sign(void) {
  const WCHAR *names[LINKS];
  WCHAR text[400];
  int k, n = 0;
  BOOL changed;
  EnterCriticalSection(&using);
  for (k = 0; k < LINKS; k++) if (links[k].open) names[n++] = links[k].viewer[0] ? links[k].viewer : L"LRemote";
  if (n < 2) swprintf(text, 400, L"%ls", n ? names[0] : L"LRemote");
  else if (n == 2) swprintf(text, 400, L"%ls và %ls", names[0], names[1]);
  else if (n == 3) swprintf(text, 400, L"%ls, %ls và %ls", names[0], names[1], names[2]);
  else swprintf(text, 400, L"%ls, %ls và %d thiết bị khác", names[0], names[1], n - 2);
  wcscat(text, L" đang điều khiển máy này. Bấm vào đây để ngắt.");
  if ((changed = lstrcmpW(text, sign_text) != 0)) lstrcpyW(sign_text, text);
  LeaveCriticalSection(&using);
  return changed;
}

/* One picture of the area, with the pointer in it, which the screen leaves out. */
static DWORD *photograph(LONG x, LONG y, LONG width, LONG height, HBITMAP *bitmap) {
  BITMAPINFO bi = { { sizeof bi.bmiHeader, width, -height, 1, 32, BI_RGB, 0, 0, 0, 0, 0 }, { { 0 } } };
  CURSORINFO c = { .cbSize = sizeof c };
  ICONINFO i;
  void *bits = NULL;
  HDC screen = GetDC(NULL), dc = CreateCompatibleDC(screen);
  HGDIOBJ was;
  BOOL ok;
  *bitmap = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
  was = SelectObject(dc, *bitmap);
  ok = *bitmap && BitBlt(dc, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT);
  if (ok && GetCursorInfo(&c) && (c.flags & CURSOR_SHOWING) && GetIconInfo(c.hCursor, &i)) {
    DrawIconEx(dc, c.ptScreenPos.x - x - (int)i.xHotspot, c.ptScreenPos.y - y - (int)i.yHotspot, c.hCursor, 0, 0, 0, NULL, DI_NORMAL);
    if (i.hbmColor) DeleteObject(i.hbmColor);
    DeleteObject(i.hbmMask);
  }
  GdiFlush();
  SelectObject(dc, was);
  DeleteDC(dc);
  ReleaseDC(NULL, screen);
  if (!ok && *bitmap) { DeleteObject(*bitmap); *bitmap = NULL; }
  return ok ? bits : NULL;
}

/* The last picture that went out on each connection. Only the thread that watches uses these. */
static struct { DWORD *rows; LONG width, height; } seen[LINKS];

/* Sends the rows that changed since the last picture. FALSE: nothing did. */
static BOOL send_picture(struct link *l) {
  int me = (int)(l - links);
  LONG x, y, w, h, top = 0, bottom, k;
  HBITMAP bitmap;
  DWORD *now;
  UINT32 head[4];
  EnterCriticalSection(&using);
  x = l->x; y = l->y; w = l->width; h = l->height;
  LeaveCriticalSection(&using);
  if (w < 1 || h < 1 || w > 16384 || h > 16384 || !(now = photograph(x, y, w, h, &bitmap))) return FALSE;
  bottom = h;
  if (l->fresh || !seen[me].rows || seen[me].width != w || seen[me].height != h) {
    l->fresh = FALSE;
    free(seen[me].rows);
    seen[me].rows = malloc((size_t)w * h * 4);
    seen[me].width = w; seen[me].height = h;
  } else {
    while (top < h && !memcmp(now + (size_t)top * w, seen[me].rows + (size_t)top * w, (size_t)w * 4)) top++;
    while (bottom > top && !memcmp(now + (size_t)(bottom - 1) * w, seen[me].rows + (size_t)(bottom - 1) * w, (size_t)w * 4)) bottom--;
  }
  if (!seen[me].rows) bottom = top;
  if (top < bottom) {
    size_t at, size = (size_t)(bottom - top) * w * 4;
    memcpy(seen[me].rows + (size_t)top * w, now + (size_t)top * w, size);
    head[0] = (UINT32)w; head[1] = (UINT32)h; head[2] = (UINT32)top; head[3] = (UINT32)(bottom - top);
    tell(PICTURE, l, head, sizeof head);
    for (at = 0; at < size; at += (size_t)k) {
      k = (LONG)min(size - at, CHUNK);
      tell(PIXELS, l, (BYTE *)(seen[me].rows + (size_t)top * w) + at, (DWORD)k);
    }
  }
  DeleteObject(bitmap);
  return top < bottom;
}

/* Watches for the secure desktop while somebody controls this machine. */
static DWORD WINAPI watch(void *unused) {
  HDESK home = GetThreadDesktop(GetCurrentThreadId()), there = NULL;
  BOOL told[LINKS] = { FALSE };
  int k;
  (void)unused;
  for (;; Sleep(40)) {
    WCHAR name[64] = L"";
    BOOL some = FALSE;
    HDESK d;
    BOOL secure;
    for (k = 0; k < LINKS; k++) if (links[k].open) some = TRUE;
    d = some ? in_use(name) : NULL;
    secure = d && is_secure(name);
    /* From one secure desktop to the next as well, such as a screen saver with a password: each needs a sign of its own. */
    if (there && (!secure || lstrcmpiW(name, sign_place))) {
      SetThreadExecutionState(ES_CONTINUOUS);
      hide_sign();
      SetThreadDesktop(home);
      CloseDesktop(there);
      there = NULL;
    }
    if (secure && !there && SetThreadDesktop(d)) {
      there = d;
      d = NULL;
      EnterCriticalSection(&using);
      lstrcpyW(sign_place, name);
      for (k = 0; k < LINKS; k++) links[k].fresh = TRUE;
      LeaveCriticalSection(&using);
      /* The lock screen would switch the display off after a minute. */
      SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
    }
    if (d) CloseDesktop(d);
    if (there && word_sign() && sign) InvalidateRect(sign, NULL, TRUE);
    if (there && !signed_there()) {
      hide_sign();
      sign_thread = CreateThread(NULL, 0, show_sign, there, 0, NULL);
      for (k = 0; k < 50 && !signed_there(); k++) Sleep(20);
    }
    for (k = 0; k < LINKS; k++) {
      struct link *l = &links[k];
      BYTE on = there && signed_there();
      if (l->untold) told[k] = l->untold = FALSE;
      if (!l->open || l->stopped) continue;
      if (told[k] != on) { told[k] = on; tell(SECURE, l, &on, 1); }
      if (on && l->want && send_picture(l)) l->want = FALSE;
    }
  }
  return 0;
}

/* ---- Listening to the gatekeeper ---- */

/* The app says which display is being viewed. It gets a whole display or nothing, so it cannot bend where a click lands. */
static void look_at(struct link *l, const BYTE *b) {
  LONG x = (LONG)u32(b), y = (LONG)u32(b + 4);
  RECT r = { x, y, x + max(1, min(100000, (LONG)u32(b + 8))), y + max(1, min(100000, (LONG)u32(b + 12))) };
  MONITORINFO m = { .cbSize = sizeof m };
  let_go(l);
  if (!GetMonitorInfoW(MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST), &m)) return;
  l->x = m.rcMonitor.left; l->y = m.rcMonitor.top;
  l->width = m.rcMonitor.right - m.rcMonitor.left; l->height = m.rcMonitor.bottom - m.rcMonitor.top;
}

static void heard(BYTE kind, struct link *l, const BYTE *b, DWORD size) {
  DWORD k;
  if (kind == OPEN) {
    if (turn == l) turn = NULL;
    memset(l, 0, sizeof *l);
    for (k = 0; k < size / 2 && k < 80; k++) l->viewer[k] = u16(b + k * 2) < 32 ? L' ' : u16(b + k * 2);
    l->fresh = l->untold = l->open = TRUE;
  } else if (kind == GONE) {
    let_go(l);
    if (turn == l) turn = NULL;
    l->open = FALSE;
  } else if (kind == AREA && size == 16) look_at(l, b);
  else if (kind == WANT) l->want = TRUE;
  else if (kind == PRESS && size > 4 && l->open && !l->stopped) {
    follow();
    /* No hidden control: where the app's sign cannot be seen, ours must be. */
    if (!is_secure(standing) || (signed_there() && !lstrcmpiW(sign_place, standing))) apply(l, u32(b), b + 4, size - 4);
  }
}

int input_press(void) {
  static BYTE b[8192];
  BYTE head[6];
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  DWORD size;
  int k;
  back = GetStdHandle(STD_OUTPUT_HANDLE);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  InitializeCriticalSection(&using);
  InitializeCriticalSection(&telling);
  CloseHandle(CreateThread(NULL, 0, watch, NULL, 0, NULL));
  while (read_all(in, head, 6) && (size = u32(head)) <= sizeof b && head[5] < LINKS && (!size || read_all(in, b, size))) {
    EnterCriticalSection(&using);
    heard(head[4], &links[head[5]], b, size);
    LeaveCriticalSection(&using);
  }
  /* The gatekeeper or the service is gone. */
  EnterCriticalSection(&using);
  for (k = 0; k < LINKS; k++) let_go(&links[k]);
  hide_sign();
  return OK;
}
