/*
 * Lock screen probe: answers, on a real PC, whether a LocalSystem helper can see the Windows sign-in screen,
 * draw on it and type into its password box. It installs nothing permanent: one temporary service and one folder,
 * both removed at the end. It never presses Enter, stores no picture and does not use the network.
 *
 * One program, three roles: the console the person starts (as administrator), the temporary service,
 * and the helper that the service starts inside the console session.
 */
#define COBJMACROS
#define _WIN32_WINNT 0x0A00
#include <initguid.h>
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <stdarg.h>
#include <stdio.h>
#include <wchar.h>
#include <wtsapi32.h>

#define SERVICE_NAME L"LRemoteLockTest"
#define FOLDER L"LRemote Lock Test"
#define BANNER_H 48
/* Everything stops by itself after this long, whatever happens. */
#define HELPER_MS 60000
#define SERVICE_MS 75000

static WCHAR dir[MAX_PATH];
static void path_in(WCHAR *out, const WCHAR *name) { swprintf(out, MAX_PATH, L"%ls\\%ls", dir, name); }

static void find_dir(void) {
  WCHAR base[MAX_PATH];
  if (!GetEnvironmentVariableW(L"ProgramFiles", base, MAX_PATH)) wcscpy(base, L"C:\\Program Files");
  swprintf(dir, MAX_PATH, L"%ls\\" FOLDER, base);
}

/* ---------- Helper: runs as LocalSystem on the screen the person sees ---------- */

static FILE *report;
static void line(const char *key, const char *fmt, ...) {
  va_list a;
  va_start(a, fmt);
  fprintf(report, "%s=", key);
  vfprintf(report, fmt, a);
  fputc('\n', report);
  fflush(report);
  va_end(a);
}

/* Attaches this thread to whatever desktop currently receives input, and returns its name. */
static BOOL follow_input_desktop(WCHAR *name, DWORD chars) {
  static HDESK held;
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_ALL);
  DWORD need;
  name[0] = 0;
  if (!d) return FALSE;
  GetUserObjectInformationW(d, UOI_NAME, name, chars * sizeof(WCHAR), &need);
  if (!SetThreadDesktop(d)) {
    /* Refused once the thread owns a window or a graphics device; fine if it already sits on that very desktop. */
    WCHAR current[64] = L"";
    GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), UOI_NAME, current, sizeof current, &need);
    CloseDesktop(d);
    return !lstrcmpiW(current, name);
  }
  if (held) CloseDesktop(held);
  held = d;
  return TRUE;
}

static BOOL on_secure_desktop(void) {
  WCHAR name[64];
  return follow_input_desktop(name, 64) && !lstrcmpiW(name, SECURE_DESKTOP);
}

typedef struct { int w, h; DWORD *px; } Shot;

static BOOL shoot(Shot *s) {
  HDC screen = GetDC(NULL), mem;
  HBITMAP bmp;
  BITMAPINFO bi = {0};
  void *bits;
  BOOL ok;
  if (!screen) return FALSE;
  s->w = GetSystemMetrics(SM_CXSCREEN);
  s->h = GetSystemMetrics(SM_CYSCREEN);
  bi.bmiHeader.biSize = sizeof bi.bmiHeader;
  bi.bmiHeader.biWidth = s->w;
  bi.bmiHeader.biHeight = -s->h;
  bi.bmiHeader.biPlanes = 1;
  bi.bmiHeader.biBitCount = 32;
  mem = CreateCompatibleDC(screen);
  bmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
  SelectObject(mem, bmp);
  ok = bmp && BitBlt(mem, 0, 0, s->w, s->h, screen, 0, 0, SRCCOPY | CAPTUREBLT);
  GdiFlush();
  if (ok) {
    s->px = malloc((size_t)s->w * s->h * 4);
    ok = s->px != NULL;
    if (ok) memcpy(s->px, bits, (size_t)s->w * s->h * 4);
  }
  DeleteDC(mem);
  if (bmp) DeleteObject(bmp);
  ReleaseDC(NULL, screen);
  return ok;
}
#ifdef PICTURES
/* Only for the empty machines of a test service: keeps what the helper saw. */
static void keep(const Shot *s, const char *name) {
  BITMAPFILEHEADER h = {0x4d42, 0, 0, 0, 54};
  BITMAPINFOHEADER b = {40, s->w, -s->h, 1, 32, 0, 0, 0, 0, 0, 0};
  char path[MAX_PATH];
  FILE *f;
  snprintf(path, sizeof path, "C:\\lock-%s.bmp", name);
  if (!s->px || !(f = fopen(path, "wb"))) return;
  h.bfSize = 54 + (DWORD)(s->w * s->h * 4);
  fwrite(&h, 14, 1, f);
  fwrite(&b, 40, 1, f);
  fwrite(s->px, 4, (size_t)s->w * s->h, f);
  fclose(f);
}
#else
#define keep(s, name) ((void)0)
#endif
static void drop(Shot *s) {
  free(s->px);
  s->px = NULL;
}

static int differs(DWORD a, DWORD b) {
  int d = 0, i;
  for (i = 0; i < 24; i += 8) {
    int x = (int)((a >> i) & 255) - (int)((b >> i) & 255);
    if (x < 0) x = -x;
    if (x > d) d = x;
  }
  return d > 24;
}
/* Number of clearly different pixels, leaving out the banner and everything that moves by itself. */
static int diff(const Shot *a, const Shot *b, const BYTE *moving) {
  int n = 0, i, end = a->w * a->h;
  if (a->w != b->w || a->h != b->h) return -1;
  for (i = a->w * BANNER_H; i < end; i++) if (!moving[i] && differs(a->px[i], b->px[i])) n++;
  return n;
}
/* Share of the picture that is not one flat colour, in percent. A blocked capture comes back black. */
static int detail(const Shot *s) {
  int n = 0, i, end = s->w * s->h;
  for (i = s->w * BANNER_H; i < end; i++) if ((s->px[i] & 0xffffff) != 0) n++;
  return (int)(100.0 * n / (end - s->w * BANNER_H));
}

static BOOL key(WORD vk, WORD unicode, BOOL up) {
  INPUT in = {0};
  in.type = INPUT_KEYBOARD;
  if (unicode) {
    in.ki.wScan = unicode;
    in.ki.dwFlags = KEYEVENTF_UNICODE;
  } else {
    /* Fixed positions on every PC keyboard, so no layout is involved. */
    in.ki.wScan = vk == '1' ? 0x02 : vk == VK_BACK ? 0x0E : 0x39;
    in.ki.wVk = vk;
    in.ki.dwFlags = KEYEVENTF_SCANCODE;
  }
  if (up) in.ki.dwFlags |= KEYEVENTF_KEYUP;
  return SendInput(1, &in, sizeof in) == 1;
}
static BOOL press(WORD vk, WORD unicode) {
  BOOL ok = key(vk, unicode, FALSE);
  Sleep(30);
  ok = key(vk, unicode, TRUE) && ok;
  Sleep(120);
  return ok;
}

/* The sign that LRemote shows whenever a machine is controlled. It must be possible on the sign-in screen too. */
static LRESULT CALLBACK banner_proc(HWND w, UINT m, WPARAM p, LPARAM l) {
  if (m == WM_PAINT) {
    PAINTSTRUCT ps;
    RECT r;
    HDC dc = BeginPaint(w, &ps);
    HFONT f = CreateFontW(22, 0, 0, 0, FW_SEMIBOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
    GetClientRect(w, &r);
    SelectObject(dc, f);
    SetTextColor(dc, RGB(255, 255, 255));
    SetBkMode(dc, TRANSPARENT);
    DrawTextW(dc, L"LRemote đang thử màn hình khoá. Đừng chạm chuột và bàn phím.", -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    EndPaint(w, &ps);
    DeleteObject(f);
    return 0;
  }
  return DefWindowProcW(w, m, p, l);
}
static HWND banner;
static DWORD WINAPI banner_thread(void *desk) {
  WNDCLASSW c = {0};
  MSG m;
  /* If this is refused the window lands on the thread's own desktop, and the picture check says so. */
  SetThreadDesktop((HDESK)desk);
  c.lpfnWndProc = banner_proc;
  c.hInstance = GetModuleHandleW(NULL);
  c.hbrBackground = CreateSolidBrush(RGB(179, 38, 30));
  c.lpszClassName = L"LRemoteLockTestBanner";
  RegisterClassW(&c);
  banner = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT, c.lpszClassName, L"LRemote", WS_POPUP | WS_VISIBLE,
    0, 0, GetSystemMetrics(SM_CXSCREEN), BANNER_H, NULL, NULL, c.hInstance, NULL);
  if (!banner) return 2;
  ShowWindow(banner, SW_SHOWNOACTIVATE);
  UpdateWindow(banner);
  while (GetMessageW(&m, NULL, 0, 0) > 0) DispatchMessageW(&m);
  return 0;
}

/* The fast capture route. The result code is all we need. */
static HRESULT duplicate(void) {
  ID3D11Device *dev = NULL;
  IDXGIDevice *dx = NULL;
  IDXGIAdapter *ad = NULL;
  IDXGIOutput *out = NULL;
  IDXGIOutput1 *out1 = NULL;
  IDXGIOutputDuplication *dup = NULL;
  HRESULT hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &dev, NULL, NULL);
  if (SUCCEEDED(hr)) hr = ID3D11Device_QueryInterface(dev, &IID_IDXGIDevice, (void **)&dx);
  if (SUCCEEDED(hr)) hr = IDXGIDevice_GetAdapter(dx, &ad);
  if (SUCCEEDED(hr)) hr = IDXGIAdapter_EnumOutputs(ad, 0, &out);
  if (SUCCEEDED(hr)) hr = IDXGIOutput_QueryInterface(out, &IID_IDXGIOutput1, (void **)&out1);
  if (SUCCEEDED(hr)) hr = IDXGIOutput1_DuplicateOutput(out1, (IUnknown *)dev, &dup);
  if (dup) IDXGIOutputDuplication_Release(dup);
  if (out1) IDXGIOutput1_Release(out1);
  if (out) IDXGIOutput_Release(out);
  if (ad) IDXGIAdapter_Release(ad);
  if (dx) IDXGIDevice_Release(dx);
  if (dev) ID3D11Device_Release(dev);
  return hr;
}

/*
 * Types three digits, looks for a change, deletes them and checks that the change is gone.
 * Three, because a PIN has at least four and signs in by itself once it is complete.
 */
static void try_typing(const char *name, BOOL unicode) {
  Shot base = {0}, now = {0};
  BYTE *moving;
  int i, k, typed = -1, erased = -1, moved = 0;
  BOOL sent = TRUE;
  char label[32];
  if (!shoot(&base)) return line(name, "no-capture");
  moving = calloc((size_t)base.w * base.h, 1);
  if (!moving) return drop(&base);
  /* The text cursor blinks and backgrounds may move; watch for two seconds and leave those pixels out. */
  for (k = 0; k < 10; k++) {
    Sleep(210);
    if (shoot(&now) && now.w == base.w && now.h == base.h)
      for (i = 0; i < base.w * base.h; i++) if (!moving[i] && differs(base.px[i], now.px[i])) moving[i] = 1, moved++;
    drop(&now);
  }
  for (k = 0; k < 3; k++) sent = press('1', unicode ? L'1' : 0) && sent;
  Sleep(500);
  if (on_secure_desktop() && shoot(&now)) typed = diff(&base, &now, moving);
  keep(&now, name);
  drop(&now);
  for (k = 0; k < 3; k++) press(VK_BACK, 0);
  Sleep(500);
  if (on_secure_desktop() && shoot(&now)) erased = diff(&base, &now, moving);
  drop(&now);
  line(name, "%s", typed >= 20 && erased >= 0 && erased * 2 < typed ? "yes" : typed >= 20 ? "unclear" : "no");
  snprintf(label, sizeof label, "%s_detail", name);
  line(label, "sent %d, changed %d, after deleting %d, moving %d", sent, typed, erased, moved);
  free(moving);
  drop(&base);
}

static int helper(void) {
  WCHAR p[MAX_PATH], name[64];
  Shot s = {0};
  DWORD start = GetTickCount();
  HANDLE t;
  HDESK d;
  int i;
  BOOL found = FALSE;
  path_in(p, L"working.txt");
  report = _wfopen(p, L"w");
  if (!report) return 1;
  line("version", "1");
  path_in(p, L"ready");
  fclose(_wfopen(p, L"w"));

  /* The person's console locks the screen now. First comes the lock picture, still on the ordinary desktop. */
  while (GetTickCount() - start < 30000) {
    path_in(p, L"locked");
    if (GetFileAttributesW(p) != INVALID_FILE_ATTRIBUTES) break;
    Sleep(200);
  }
  Sleep(3000);
  follow_input_desktop(name, 64);
  line("desktop_after_lock", "%ls", name);
  /* A key press lifts the lock picture and brings up the password box on the secure desktop. */
  for (i = 0; i < 4 && !found; i++) {
    if (on_secure_desktop()) found = TRUE;
    else {
      follow_input_desktop(name, 64);
      press(VK_SPACE, 0);
      Sleep(2000);
      found = on_secure_desktop();
    }
  }
  follow_input_desktop(name, 64);
  line("reached_sign_in", "%s", found ? "yes" : "no");
  if (found) {
    POINT want, got = {0};
    Sleep(2500);
    on_secure_desktop();
    if (shoot(&s)) line("see", "%s", detail(&s) > 5 ? "yes" : "black");
    else line("see", "no (%lu)", GetLastError());
    line("screen", "%dx%d", s.w, s.h);
    line("detail", "%d", s.px ? detail(&s) : -1);
    keep(&s, "first");
    drop(&s);
    line("fast_capture", "0x%08lx", (unsigned long)duplicate());

    d = OpenInputDesktop(0, FALSE, GENERIC_ALL);
    t = CreateThread(NULL, 0, banner_thread, d, 0, NULL);
    Sleep(1200);
    if (shoot(&s)) {
      DWORD c = s.px[(BANNER_H / 2) * s.w + 8] & 0xffffff;
      line("sign_detail", "window %s, colour %06lx", banner ? "yes" : "no", (unsigned long)c);
      line("sign", "%s", ((c >> 16) & 255) > 150 && ((c >> 8) & 255) < 80 ? "yes" : "no");
    }
    drop(&s);

    want.x = GetSystemMetrics(SM_CXSCREEN) - 40;
    want.y = GetSystemMetrics(SM_CYSCREEN) / 2;
    {
      INPUT in = {0};
      in.type = INPUT_MOUSE;
      in.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
      in.mi.dx = MulDiv(want.x, 65536, GetSystemMetrics(SM_CXSCREEN)) + 1;
      in.mi.dy = MulDiv(want.y, 65536, GetSystemMetrics(SM_CYSCREEN)) + 1;
      SendInput(1, &in, sizeof in);
    }
    Sleep(300);
    GetCursorPos(&got);
    line("mouse", "%s", abs(got.x - want.x) < 4 && abs(got.y - want.y) < 4 ? "yes" : "no");

    try_typing("type_keys", FALSE);
    if (on_secure_desktop()) try_typing("type_text", TRUE);
    if (banner) PostMessageW(banner, WM_CLOSE, 0, 0);
    (void)t;
  }
  line("seconds", "%lu", (unsigned long)(GetTickCount() - start) / 1000);
  fclose(report);
  {
    WCHAR done[MAX_PATH];
    path_in(p, L"working.txt");
    path_in(done, L"result.txt");
    MoveFileExW(p, done, MOVEFILE_REPLACE_EXISTING);
  }
  return 0;
}

/* ---------- Temporary service: LocalSystem, starts the helper on the screen ---------- */

static SERVICE_STATUS_HANDLE handle;
static void tell(DWORD state, DWORD error) {
  SERVICE_STATUS s = {SERVICE_WIN32_OWN_PROCESS, state, state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP : 0, error, 0, 0, 0};
  SetServiceStatus(handle, &s);
}
static HANDLE stop_event;
static void WINAPI control(DWORD c) {
  if (c == SERVICE_CONTROL_STOP) SetEvent(stop_event);
}
static DWORD start_helper(HANDLE *process) {
  HANDLE mine = NULL, copy = NULL;
  DWORD session = WTSGetActiveConsoleSessionId(), error = 0;
  STARTUPINFOW si = {0};
  PROCESS_INFORMATION pi = {0};
  WCHAR cmd[MAX_PATH + 16];
  WCHAR desktop[] = L"winsta0\\default";
  si.cb = sizeof si;
  si.lpDesktop = desktop;
  swprintf(cmd, MAX_PATH + 16, L"\"%ls\\probe.exe\" helper", dir);
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mine) ||
      !DuplicateTokenEx(mine, TOKEN_ALL_ACCESS, NULL, SecurityImpersonation, TokenPrimary, &copy) ||
      !SetTokenInformation(copy, TokenSessionId, &session, sizeof session) ||
      !CreateProcessAsUserW(copy, NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, dir, &si, &pi)) error = GetLastError();
  if (mine) CloseHandle(mine);
  if (copy) CloseHandle(copy);
  if (pi.hThread) CloseHandle(pi.hThread);
  *process = pi.hProcess;
  return error;
}
static void WINAPI service_main(DWORD argc, LPWSTR *argv) {
  HANDLE wait[2] = {0};
  DWORD error;
  (void)argc;
  (void)argv;
  stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  handle = RegisterServiceCtrlHandlerW(SERVICE_NAME, control);
  tell(SERVICE_RUNNING, 0);
  error = start_helper(&wait[0]);
  if (error) {
    WCHAR p[MAX_PATH];
    FILE *f;
    path_in(p, L"result.txt");
    f = _wfopen(p, L"w");
    if (f) {
      fprintf(f, "helper_error=%lu\n", (unsigned long)error);
      fclose(f);
    }
  } else {
    wait[1] = stop_event;
    if (WaitForMultipleObjects(2, wait, FALSE, SERVICE_MS) != WAIT_OBJECT_0) TerminateProcess(wait[0], 1);
  }
  tell(SERVICE_STOPPED, error);
}

/* ---------- What the person starts ---------- */

static void say(const WCHAR *fmt, ...) {
  WCHAR w[2048];
  char u[6144];
  DWORD n;
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  va_list a;
  va_start(a, fmt);
  _vsnwprintf(w, 2047, fmt, a);
  w[2047] = 0;
  va_end(a);
  if (WriteConsoleW(out, w, (DWORD)wcslen(w), &n, NULL)) return;
  n = (DWORD)WideCharToMultiByte(CP_UTF8, 0, w, -1, u, sizeof u, NULL, NULL);
  if (n) WriteFile(out, u, n - 1, &n, NULL);
}
static BOOL exists(const WCHAR *name) {
  WCHAR p[MAX_PATH];
  path_in(p, name);
  return GetFileAttributesW(p) != INVALID_FILE_ATTRIBUTES;
}
/* Removes everything this program made. Returns whether anything is left. */
static BOOL clean(void) {
  static const WCHAR *files[] = {L"ready", L"locked", L"working.txt", L"result.txt", L"probe.exe"};
  SC_HANDLE scm = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT), s;
  SERVICE_STATUS st;
  int i, k;
  BOOL gone = TRUE;
  if (scm && (s = OpenServiceW(scm, SERVICE_NAME, SERVICE_STOP | SERVICE_QUERY_STATUS | DELETE))) {
    ControlService(s, SERVICE_CONTROL_STOP, &st);
    for (k = 0; k < 50 && QueryServiceStatus(s, &st) && st.dwCurrentState != SERVICE_STOPPED; k++) Sleep(100);
    DeleteService(s);
    CloseServiceHandle(s);
  }
  if (scm && (s = OpenServiceW(scm, SERVICE_NAME, SERVICE_QUERY_STATUS))) {
    gone = FALSE;
    CloseServiceHandle(s);
  }
  if (scm) CloseServiceHandle(scm);
  for (k = 0; k < 20; k++) {
    for (i = 0; i < 5; i++) {
      WCHAR p[MAX_PATH];
      path_in(p, files[i]);
      DeleteFileW(p);
    }
    if (RemoveDirectoryW(dir) || GetFileAttributesW(dir) == INVALID_FILE_ATTRIBUTES) return gone;
    Sleep(250);
  }
  return FALSE;
}
static DWORD begin(void) {
  WCHAR me[MAX_PATH], to[MAX_PATH], cmd[MAX_PATH + 16];
  SC_HANDLE scm, s;
  DWORD error = 0;
  /* Program Files, because a LocalSystem program must not sit where other programs can replace it. */
  if (!CreateDirectoryW(dir, NULL)) return GetLastError();
  GetModuleFileNameW(NULL, me, MAX_PATH);
  path_in(to, L"probe.exe");
  if (!CopyFileW(me, to, TRUE)) return GetLastError();
  swprintf(cmd, MAX_PATH + 16, L"\"%ls\" service", to);
  scm = OpenSCManagerW(NULL, NULL, SC_MANAGER_CREATE_SERVICE);
  if (!scm) return GetLastError();
  s = CreateServiceW(scm, SERVICE_NAME, L"LRemote Lock Test", SERVICE_START | SERVICE_QUERY_STATUS | DELETE, SERVICE_WIN32_OWN_PROCESS,
    SERVICE_DEMAND_START, SERVICE_ERROR_IGNORE, cmd, NULL, NULL, NULL, NULL, NULL);
  if (!s) error = GetLastError();
  else {
    if (!StartServiceW(s, 0, NULL)) error = GetLastError();
    /* Marked for deletion while it still runs, so it disappears even if this window is closed. */
    DeleteService(s);
    CloseServiceHandle(s);
  }
  CloseServiceHandle(scm);
  return error;
}

static char result[4096];
static const char *value(const char *k) {
  static char out[8][128];
  static int turn;
  char *slot = out[turn = (turn + 1) % 8], find[64], *at;
  snprintf(find, sizeof find, "\n%s=", k);
  at = strstr(result, find);
  slot[0] = 0;
  if (at) {
    at += strlen(find);
    snprintf(slot, 128, "%.*s", (int)strcspn(at, "\r\n"), at);
  }
  return slot;
}
static const WCHAR *verdict(const char *k) {
  const char *v = value(k);
  return !strcmp(v, "yes") ? L"ĐƯỢC" : !strcmp(v, "unclear") ? L"chưa rõ" : v[0] ? L"KHÔNG" : L"chưa thử";
}
/* GetVersionEx lies to programs without a manifest entry, so ask ntdll. */
static void windows_version(WCHAR *out, size_t n) {
  RTL_OSVERSIONINFOW v = {0};
  LONG(WINAPI *get)(RTL_OSVERSIONINFOW *) = (void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
  DWORD ubr = 0, size = sizeof ubr;
  v.dwOSVersionInfoSize = sizeof v;
  if (get) get(&v);
  RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"UBR", RRF_RT_REG_DWORD, NULL, &ubr, &size);
  _snwprintf(out, n, L"%lu.%lu.%lu.%lu", v.dwMajorVersion, v.dwMinorVersion, v.dwBuildNumber, ubr);
}
static void pause_end(void) {
  say(L"\r\nNhấn Enter để đóng.");
  getwchar();
}

static int console(void) {
  DWORD session = 0, error, i;
  WCHAR version[64], p[MAX_PATH], out[MAX_PATH];
  FILE *f;
  size_t n;
  ProcessIdToSessionId(GetCurrentProcessId(), &session);
  windows_version(version, 64);
  SetConsoleTitleW(L"LRemote: thử màn hình khoá");
  say(L"LRemote: thử màn hình khoá\r\n\r\n"
      L"Chương trình sẽ khoá màn hình rồi thử nhìn, vẽ và gõ 3 số vào ô mật khẩu, sau đó xoá đi.\r\n"
      L"Nó không nhấn Enter, không cần mật khẩu của bạn, không chụp ảnh và không dùng mạng.\r\n"
      L"Thử xong nó tự gỡ hết những gì đã tạo.\r\n\r\n");
  if (session != WTSGetActiveConsoleSessionId()) {
    say(L"Bạn đang vào máy này từ xa. Hãy ngồi tại PC rồi chạy lại.\r\n");
    return pause_end(), 1;
  }
  if (!clean()) {
    say(L"Lần thử trước chưa dọn xong. Khởi động lại PC rồi chạy lại.\r\n");
    return pause_end(), 1;
  }
  say(L"Lưu việc đang làm. Khi màn hình khoá, đừng chạm chuột và bàn phím trong 40 giây,\r\nrồi mở khoá như mọi khi.\r\n\r\nNhấn Enter để bắt đầu, hoặc đóng cửa sổ này để thôi.");
  getwchar();
  error = begin();
  for (i = 0; !error && i < 100 && !exists(L"ready") && !exists(L"result.txt"); i++) Sleep(100);
  if (error || !exists(L"ready")) {
    path_in(p, L"result.txt");
    f = _wfopen(p, L"r");
    if (f) {
      if (fgets(result, sizeof result, f)) say(L"\r\n%hs", result);
      fclose(f);
    }
    clean();
    say(L"\r\nKhông bắt đầu được (mã %lu). Đã dọn sạch. Gửi mã này cho người làm LRemote.\r\n", error);
    return pause_end(), 1;
  }
  say(L"\r\nKhoá màn hình sau 3 giây...\r\n");
  Sleep(3000);
  if (!LOCK()) say(L"Không khoá được màn hình (mã %lu).\r\n", GetLastError());
  path_in(p, L"locked");
  f = _wfopen(p, L"w");
  if (f) fclose(f);
  for (i = 0; i < SERVICE_MS / 200 && !exists(L"result.txt"); i++) Sleep(200);
  /* The leading line break lets value() find the first entry too. */
  result[0] = '\n';
  path_in(p, exists(L"result.txt") ? L"result.txt" : L"working.txt");
  f = _wfopen(p, L"r");
  if (f) {
    n = fread(result + 1, 1, sizeof result - 2, f);
    result[n + 1] = 0;
    fclose(f);
  }
  Sleep(500);
  i = clean();
  say(L"\r\n=== KẾT QUẢ ===\r\nWindows %ls\r\n", version);
  if (strcmp(value("reached_sign_in"), "yes")) say(L"Không tới được màn hình nhập mật khẩu.\r\n");
  else {
    say(L"Nhìn thấy màn hình đăng nhập: %ls\r\n", verdict("see"));
    say(L"Hiện dải đỏ báo hiệu:         %ls\r\n", verdict("sign"));
    say(L"Di chuột:                     %ls\r\n", verdict("mouse"));
    say(L"Gõ phím vào ô mật khẩu:       %ls\r\n", verdict("type_keys"));
    say(L"Gõ kiểu gửi chữ:              %ls\r\n", verdict("type_text"));
  }
  /* A plain text file beside the program, to send back. Nothing personal in it. */
  GetModuleFileNameW(NULL, out, MAX_PATH);
  {
    WCHAR *slash = wcsrchr(out, L'\\');
    if (slash) wcscpy(slash + 1, L"ket-qua.txt");
  }
  f = _wfopen(out, L"wb");
  if (f) {
    fprintf(f, "windows=%ls%s", version, result);
    fclose(f);
    say(L"\r\nĐã lưu chi tiết vào ket-qua.txt cạnh chương trình này. Gửi lại tệp đó.\r\n");
  } else say(L"\r\nChụp lại cửa sổ này rồi gửi lại.\r\n%hs", result);
  say(i ? L"Đã gỡ dịch vụ thử và thư mục tạm.\r\n" : L"Còn sót vài tệp tạm trong %ls, khởi động lại PC rồi xoá thư mục đó.\r\n", dir);
  return pause_end(), 0;
}

int wmain(int argc, WCHAR **argv) {
  find_dir();
  if (argc > 1 && !wcscmp(argv[1], L"service")) {
    SERVICE_TABLE_ENTRYW t[] = {{(LPWSTR)SERVICE_NAME, service_main}, {NULL, NULL}};
    return StartServiceCtrlDispatcherW(t) ? 0 : 1;
  }
  if (argc > 1 && !wcscmp(argv[1], L"helper")) return helper();
  return console();
}
