/*
 * Can a window of an ordinary program hide the screen of a PC from the people around it while the picture still reaches
 * the person who controls it? For the empty machines of a test service: it opens windows and stores pictures.
 *
 * "room" pictures are taken while the cover may be captured, so they show what the monitor shows. "far" pictures are taken
 * with the cover left out of captures, so they show what a controlling device would get.
 */
#define COBJMACROS
#define _WIN32_WINNT 0x0A00
#include <initguid.h>
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <shellapi.h>
#include <stdio.h>

#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x11
#endif

typedef struct { float m[5][5]; } Effect;
static int W, H;

static void keep(const char *name, const DWORD *px, int stride) {
  BITMAPFILEHEADER h = {0x4d42, 0, 0, 0, 54};
  BITMAPINFOHEADER b = {40, W, -H, 1, 32, 0, 0, 0, 0, 0, 0};
  char path[MAX_PATH];
  FILE *f;
  long long bright = 0;
  int x, y;
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) { DWORD p = px[y * stride + x]; bright += (p & 255) + (p >> 8 & 255) + (p >> 16 & 255); }
  printf("%s: mean brightness %.1f\n", name, bright / 3.0 / W / H);
  snprintf(path, sizeof path, "C:\\cover-%s.bmp", name);
  if (!(f = fopen(path, "wb"))) return;
  h.bfSize = 54 + (DWORD)(W * H * 4);
  fwrite(&h, 14, 1, f); fwrite(&b, 40, 1, f);
  for (y = 0; y < H; y++) fwrite(px + y * stride, 4, (size_t)W, f);
  fclose(f);
}

static void by_gdi(const char *name) {
  HDC screen = GetDC(NULL), mem = CreateCompatibleDC(screen);
  BITMAPINFO bi = {{sizeof bi.bmiHeader, W, -H, 1, 32, 0, 0, 0, 0, 0, 0}, {{0, 0, 0, 0}}};
  void *bits;
  HBITMAP bmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
  char full[80];
  SelectObject(mem, bmp);
  if (!BitBlt(mem, 0, 0, W, H, screen, 0, 0, SRCCOPY | CAPTUREBLT)) printf("BitBlt failed: %lu\n", GetLastError());
  GdiFlush();
  snprintf(full, sizeof full, "%s-gdi", name);
  keep(full, bits, W);
  DeleteDC(mem); DeleteObject(bmp); ReleaseDC(NULL, screen);
}

static void by_dxgi(const char *name) {
  ID3D11Device *dev = NULL; ID3D11DeviceContext *ctx = NULL; IDXGIDevice *dd = NULL; IDXGIAdapter *ad = NULL; IDXGIOutput *out = NULL; IDXGIOutput1 *o1 = NULL;
  IDXGIOutputDuplication *dup = NULL; IDXGIResource *res = NULL; ID3D11Texture2D *tex = NULL, *copy = NULL;
  DXGI_OUTDUPL_FRAME_INFO info; D3D11_TEXTURE2D_DESC d; D3D11_MAPPED_SUBRESOURCE map;
  HRESULT hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &dev, NULL, &ctx);
  char full[80];
  int i;
  if (SUCCEEDED(hr)) hr = ID3D11Device_QueryInterface(dev, &IID_IDXGIDevice, (void **)&dd);
  if (SUCCEEDED(hr)) hr = IDXGIDevice_GetAdapter(dd, &ad);
  if (SUCCEEDED(hr)) hr = IDXGIAdapter_EnumOutputs(ad, 0, &out);
  if (SUCCEEDED(hr)) hr = IDXGIOutput_QueryInterface(out, &IID_IDXGIOutput1, (void **)&o1);
  if (SUCCEEDED(hr)) hr = IDXGIOutput1_DuplicateOutput(o1, (IUnknown *)dev, &dup);
  if (FAILED(hr)) { printf("%s-dxgi: 0x%08lx\n", name, hr); return; }
  for (i = 0; i < 20; i++) {
    hr = IDXGIOutputDuplication_AcquireNextFrame(dup, 300, &info, &res);
    if (SUCCEEDED(hr) && info.LastPresentTime.QuadPart) break;
    if (SUCCEEDED(hr)) { IDXGIResource_Release(res); res = NULL; IDXGIOutputDuplication_ReleaseFrame(dup); }
    InvalidateRect(NULL, NULL, TRUE);
  }
  if (res && SUCCEEDED(IDXGIResource_QueryInterface(res, &IID_ID3D11Texture2D, (void **)&tex))) {
    ID3D11Texture2D_GetDesc(tex, &d);
    d.Usage = D3D11_USAGE_STAGING; d.BindFlags = 0; d.CPUAccessFlags = D3D11_CPU_ACCESS_READ; d.MiscFlags = 0;
    if (SUCCEEDED(ID3D11Device_CreateTexture2D(dev, &d, NULL, &copy))) {
      ID3D11DeviceContext_CopyResource(ctx, (ID3D11Resource *)copy, (ID3D11Resource *)tex);
      if (SUCCEEDED(ID3D11DeviceContext_Map(ctx, (ID3D11Resource *)copy, 0, D3D11_MAP_READ, 0, &map))) {
        snprintf(full, sizeof full, "%s-dxgi", name);
        keep(full, map.pData, (int)map.RowPitch / 4);
        ID3D11DeviceContext_Unmap(ctx, (ID3D11Resource *)copy, 0);
      }
      ID3D11Texture2D_Release(copy);
    }
    ID3D11Texture2D_Release(tex);
  } else printf("%s-dxgi: no frame, 0x%08lx\n", name, hr);
  if (res) IDXGIResource_Release(res);
  IDXGIOutputDuplication_Release(dup); IDXGIOutput1_Release(o1); IDXGIOutput_Release(out); IDXGIAdapter_Release(ad); IDXGIDevice_Release(dd);
  ID3D11DeviceContext_Release(ctx); ID3D11Device_Release(dev);
}

static LRESULT CALLBACK proc(HWND w, UINT m, WPARAM a, LPARAM b) {
  if (m == WM_PAINT) {
    PAINTSTRUCT p;
    HDC dc = BeginPaint(w, &p);
    RECT r;
    GetClientRect(w, &r);
    FillRect(dc, &r, GetStockObject(BLACK_BRUSH));
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(255, 0, 255));
    DrawTextW(dc, L"This PC is being controlled from another place", -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    EndPaint(w, &p);
    return 0;
  }
  return DefWindowProcW(w, m, a, b);
}

static HWND cover;
static void wait(DWORD ms) {
  MSG m;
  ULONGLONG end = GetTickCount64() + ms;
  while (GetTickCount64() < end) {
    while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); }
    Sleep(10);
  }
}
static void key(WORD k) {
  INPUT i[2] = {{0}};
  i[0].type = i[1].type = INPUT_KEYBOARD;
  i[0].ki.wVk = i[1].ki.wVk = k;
  i[1].ki.dwFlags = KEYEVENTF_KEYUP;
  printf("SendInput %u\n", SendInput(2, i, sizeof *i));
}
static void run(const WCHAR *what, const WCHAR *with) { ShellExecuteW(NULL, L"open", what, with, NULL, SW_SHOWNORMAL); }

static int seen, injected;
static LRESULT CALLBACK keys(int code, WPARAM a, LPARAM b) {
  if (code == HC_ACTION) { seen++; if (((KBDLLHOOKSTRUCT *)b)->flags & LLKHF_INJECTED) injected++; }
  return CallNextHookEx(NULL, code, a, b);
}

int wmain(void) {
  WNDCLASSW c = {0};
  HMODULE mag;
  BOOL (WINAPI *start)(void), (WINAPI *stop)(void), (WINAPI *effect)(Effect *);
  HHOOK hook;
  POINT p = {200, 200};
  WCHAR name[80];
  setvbuf(stdout, NULL, _IONBF, 0);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  W = GetSystemMetrics(SM_CXSCREEN); H = GetSystemMetrics(SM_CYSCREEN);
  printf("%dx%d\n", W, H);
  run(L"notepad.exe", NULL);
  wait(3000);
  by_gdi("0-before"); by_dxgi("0-before");

  c.lpfnWndProc = proc; c.hInstance = GetModuleHandleW(NULL); c.lpszClassName = L"probe";
  RegisterClassW(&c);
  cover = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED, L"probe", L"", WS_POPUP, 0, 0, W, H, NULL, NULL, c.hInstance, NULL);
  SetLayeredWindowAttributes(cover, 0, 255, LWA_ALPHA);
  ShowWindow(cover, SW_SHOWNOACTIVATE);
  wait(800);
  by_gdi("1-room"); by_dxgi("1-room");
  GetClassNameW(GetAncestor(WindowFromPoint(p), GA_ROOT), name, 80);
  printf("a click at 200,200 reaches: %ls\n", name);

  /* What Windows itself keeps above other windows. */
  hook = SetWindowsHookExW(WH_KEYBOARD_LL, keys, c.hInstance, 0);
  key(VK_LWIN);
  wait(3000);
  printf("the hook saw %d keys, %d of them marked as sent by a program\n", seen, injected);
  by_gdi("2-room-start-menu");
  key(VK_ESCAPE);
  wait(800);
  run(L"taskmgr.exe", NULL);
  wait(3000);
  by_gdi("3-room-task-manager");
  run(L"powershell.exe", L"-WindowStyle Hidden -Command \"Add-Type -AssemblyName System.Windows.Forms; $n = New-Object Windows.Forms.NotifyIcon; $n.Icon = [Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(9000, 'Secret title', 'Secret text', 'Info'); Start-Sleep 9\"");
  wait(5000);
  by_gdi("4-room-notification");

  printf("left out of captures: %d\n", SetWindowDisplayAffinity(cover, WDA_EXCLUDEFROMCAPTURE));
  wait(800);
  by_gdi("5-far"); by_dxgi("5-far");

  /* A colour effect over everything, start menu included: only a full magenta stays, as white. */
  mag = LoadLibraryW(L"Magnification.dll");
  start = (void *)GetProcAddress(mag, "MagInitialize"); stop = (void *)GetProcAddress(mag, "MagUninitialize"); effect = (void *)GetProcAddress(mag, "MagSetFullscreenColorEffect");
  {
    Effect e = {{{40, 40, 40, 0, 0}, {-40, -40, -40, 0, 0}, {40, 40, 40, 0, 0}, {0, 0, 0, 1, 0}, {-79, -79, -79, 0, 1}}};
    Effect none = {{{1, 0, 0, 0, 0}, {0, 1, 0, 0, 0}, {0, 0, 1, 0, 0}, {0, 0, 0, 1, 0}, {0, 0, 0, 0, 1}}};
    printf("MagInitialize %d\n", start && start());
    ShowWindow(cover, SW_HIDE);
    printf("effect %d, error %lu\n", effect && effect(&e), GetLastError());
    wait(1000);
    by_gdi("6-effect"); by_dxgi("6-effect");
    if (effect) effect(&none);
    if (stop) stop();
  }
  UnhookWindowsHookEx(hook);
  system("taskkill /f /im notepad.exe /im Taskmgr.exe >nul 2>&1");
  return 0;
}
