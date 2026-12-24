/*
 * Mouse and keyboard on windows with administrator rights.
 *
 *   input-on <this machine's key> <device key>...   install or replace, with the devices that may use it
 *   input-off                                       remove
 *   input-state                                     exit code only
 *   input-run                                       the service, used by Windows itself
 *   input-press                                     the helper, started by the service
 *
 * Windows drops input that a program sends to a window with more rights than its own, so the app alone can never click
 * there. This part is off until the person at the machine turns it on and answers Windows' own prompt.
 *
 * The service runs as LocalSystem and does one thing: it keeps a helper running in the desktop session of the person who
 * turned it on. The helper has that person's ordinary token, without their administrator group, but at the integrity
 * level "high". That is enough to send input to administrator windows, and it keeps ordinary programs from changing the
 * helper or reading its memory. Neither has a connection to the network.
 *
 * The app passes events on through a named pipe, and the helper does not believe it: any program of the same person
 * could take the app's place. The controlling device signs in to the helper with its device key and encrypts every event
 * for it. packages/protocol/src/guard.ts is the other half and describes the messages.
 *
 *   %ProgramFiles%\LRemote Input\LRemoteInput.exe   a copy of this file
 *   %ProgramFiles%\LRemote Input\devices.txt        who turned it on, this machine's key, and the devices allowed in
 */
#include "common.h"
#include <bcrypt.h>
#include <sddl.h>
#include <stdio.h>
#include <wtsapi32.h>

#define NAME L"LRemoteInput"
#define VERSION 1
#define KEY 87            /* a P-256 public key: 65 bytes in base64url */
#define SIGNATURE 86      /* 64 bytes in base64url */
#define DEVICES 40
#define SESSIONS 8
#define PIPES 4
/* Of the helper's process. Only Windows itself may touch it; administrators may see that it runs. */
#define CLOSED L"D:P(A;;GA;;;SY)(A;;0x1000;;;BA)S:(ML;;NWNRNX;;;HI)"

/* Exit codes of the helper, for setup.log. */
enum { NO_LIST = 31, NO_CIPHERS = 32, NO_PIPE = 33 };

static WCHAR folder[PATHS], exe[PATHS], list[PATHS];

static void paths(void) {
  join(exe, folder, L"LRemoteInput.exe");
  join(list, folder, L"devices.txt");
}
void input_paths(const WCHAR *program_files) { join(folder, program_files, L"LRemote Input"); paths(); }
/* For the two that run from there. */
static void own_paths(void) {
  wcscpy(folder, self);
  *wcsrchr(folder, L'\\') = 0;
  paths();
  wcscpy(log_folder, folder);
}
int input_state(void) { return service_state(NAME); }

/* ---- Turning it on and off, with administrator rights ---- */

static BOOL is_base64url(const WCHAR *s, size_t length) {
  size_t k;
  for (k = 0; s[k]; k++) if (!(s[k] < 128 && (isalnum((int)s[k]) || s[k] == L'-' || s[k] == L'_'))) return FALSE;
  return k == length;
}

static BOOL write_list(const WCHAR *owner, int count, WCHAR **keys) {
  char text[256 + (DEVICES + 1) * (KEY + 2)];
  int k, n = snprintf(text, 256, "%ls\n", owner);
  DWORD done = 0;
  HANDLE f;
  for (k = 0; k < count; k++) n += snprintf(text + n, KEY + 2, "%ls\n", keys[k]);
  f = CreateFileW(list, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
  if (f == INVALID_HANDLE_VALUE) return FALSE;
  WriteFile(f, text, (DWORD)n, &done, NULL);
  CloseHandle(f);
  return done == (DWORD)n;
}

static BOOL create_service(void) {
  WCHAR line[PATHS + 32];
  SC_ACTION again[] = { { SC_ACTION_RESTART, 5000 }, { SC_ACTION_RESTART, 30000 }, { SC_ACTION_RESTART, 60000 } };
  SERVICE_FAILURE_ACTIONSW fail = { 86400, NULL, NULL, 3, again };
  SERVICE_DESCRIPTIONW about = { L"Lets this account's own devices use the mouse and keyboard on administrator windows during a LRemote session. Turn it off in LRemote's settings." };
  /* To ask who is signed in, and to start a program for them. */
  SERVICE_REQUIRED_PRIVILEGES_INFOW few = { L"SeTcbPrivilege\0SeAssignPrimaryTokenPrivilege\0SeIncreaseQuotaPrivilege\0SeChangeNotifyPrivilege\0" };
  SC_HANDLE m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CREATE_SERVICE), s = NULL;
  swprintf(line, PATHS + 32, L"\"%ls\" input-run", exe);
  if (m) s = CreateServiceW(m, NAME, L"LRemote Input", SERVICE_CHANGE_CONFIG | SERVICE_START, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START,
                            SERVICE_ERROR_NORMAL, line, NULL, NULL, NULL, NULL, NULL);
  if (!s) note(L"input: CreateService failed", GetLastError());
  if (m) CloseServiceHandle(m);
  if (!s) return FALSE;
  ChangeServiceConfig2W(s, SERVICE_CONFIG_DESCRIPTION, &about);
  ChangeServiceConfig2W(s, SERVICE_CONFIG_FAILURE_ACTIONS, &fail);
  if (!ChangeServiceConfig2W(s, SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO, &few)) note(L"input: could not drop privileges", GetLastError());
  CloseServiceHandle(s);
  return TRUE;
}

static BOOL start(void) {
  SC_HANDLE s = open_service(NAME, SERVICE_START);
  BOOL ok = s && (StartServiceW(s, 0, NULL) || GetLastError() == ERROR_SERVICE_ALREADY_RUNNING);
  int k;
  if (!ok) note(L"input: start failed", GetLastError());
  if (s) CloseServiceHandle(s);
  for (k = 0; ok && k < 100 && service_state(NAME) != OK; k++) Sleep(100);
  return ok && service_state(NAME) == OK;
}

static int turn_on(const WCHAR *owner, int count, WCHAR **keys) {
  WCHAR next[PATHS], old[PATHS];
  BOOL had = service_state(NAME) != NONE;
  int k;
  if (count < 2 || count > DEVICES + 1) return USAGE;
  for (k = 0; k < count; k++) if (!is_base64url(keys[k], KEY)) return USAGE;
  if (had && !stop_service(NAME)) return SERVICE;
  /* Protected, and readable by everyone, so the app can show who is on the list. The label keeps out programs with ordinary
     rights even where the person's administrator group is always on. */
  if (!had) delete_tree(folder);
  if (!exists(folder) && !make_folder(folder, L"(A;OICI;0x1200a9;;;BU)S:(ML;OICI;NW;;;HI)")) return COPY;
  swprintf(next, PATHS, L"%ls.new", exe);
  swprintf(old, PATHS, L"%ls.old", exe);
  DeleteFileW(old);
  if (!copy_file(self, next, TRUE) || (exists(exe) && !move_soon(exe, old)) || !move_soon(next, exe) || !write_list(owner, count, keys)) {
    note(L"input: copying failed", GetLastError());
    if (!exists(exe)) move_soon(old, exe);
    if (had) start(); else delete_tree(folder);
    return COPY;
  }
  DeleteFileW(old);
  if (!had && !create_service()) { delete_tree(folder); return SERVICE; }
  if (start()) return OK;
  stop_service(NAME);
  remove_service(NAME);
  delete_soon(folder);
  return NOT_STARTED;
}

int input_off(void) {
  if (service_state(NAME) == NONE) return NONE;
  if (!stop_service(NAME) || !remove_service(NAME)) { note(L"input: could not remove the service", GetLastError()); return SERVICE; }
  delete_soon(folder);
  return OK;
}

int input_command(const WCHAR *owner, int argc, WCHAR **argv) {
  wcscpy(log_folder, folder);
  if (!wcscmp(argv[1], L"input-on")) return turn_on(owner, argc - 2, argv + 2);
  return argc == 2 && !wcscmp(argv[1], L"input-off") ? input_off() : USAGE;
}

/* ---- The list ---- */

struct allowed { char owner[200], host[KEY + 1], device[DEVICES][KEY + 1]; int count; };

static BOOL read_list(struct allowed *a) {
  static const char *space = "\r\n";
  char text[8192], *at, *more = NULL;
  DWORD n = 0;
  HANDLE f = CreateFileW(list, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  memset(a, 0, sizeof *a);
  if (f == INVALID_HANDLE_VALUE) return FALSE;
  ReadFile(f, text, sizeof text - 1, &n, NULL);
  CloseHandle(f);
  text[n] = 0;
  if (!(at = strtok_s(text, space, &more)) || strlen(at) >= sizeof a->owner) return FALSE;
  strcpy(a->owner, at);
  if (!(at = strtok_s(NULL, space, &more)) || strlen(at) != KEY) return FALSE;
  strcpy(a->host, at);
  while (a->count < DEVICES && (at = strtok_s(NULL, space, &more))) if (strlen(at) == KEY) strcpy(a->device[a->count++], at);
  return a->count > 0;
}

/* ---- The service ---- */

static SERVICE_STATUS_HANDLE handle;
static HANDLE stopping, changed;

static void report(DWORD now, DWORD wait) {
  SERVICE_STATUS s = { SERVICE_WIN32_OWN_PROCESS, now, now == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE : 0, NO_ERROR, 0, 0, wait };
  SetServiceStatus(handle, &s);
}

static DWORD WINAPI on_control(DWORD what, DWORD type, void *more, void *context) {
  (void)type; (void)more; (void)context;
  if (what == SERVICE_CONTROL_STOP || what == SERVICE_CONTROL_SHUTDOWN) { report(SERVICE_STOP_PENDING, 10000); SetEvent(stopping); return NO_ERROR; }
  if (what == SERVICE_CONTROL_SESSIONCHANGE) { SetEvent(changed); return NO_ERROR; }
  return what == SERVICE_CONTROL_INTERROGATE ? NO_ERROR : ERROR_CALL_NOT_IMPLEMENTED;
}

/* This file is also started from folders that others can write to, where a wtsapi32.dll could be waiting next to it. */
static BOOL (WINAPI *sessions)(HANDLE, DWORD, DWORD, PWTS_SESSION_INFOW *, DWORD *);
static BOOL (WINAPI *session_token)(ULONG, HANDLE *);
static void (WINAPI *free_sessions)(void *);
static BOOL load_sessions(void) {
  HMODULE m = LoadLibraryExW(L"wtsapi32.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (!m) return FALSE;
  sessions = (void *)GetProcAddress(m, "WTSEnumerateSessionsW");
  session_token = (void *)GetProcAddress(m, "WTSQueryUserToken");
  free_sessions = (void *)GetProcAddress(m, "WTSFreeMemory");
  return sessions && session_token && free_sessions;
}

static BOOL belongs_to(HANDLE token, const char *owner) {
  BYTE buf[256];
  DWORD n;
  char *s = NULL;
  BOOL same = GetTokenInformation(token, TokenUser, buf, sizeof buf, &n) && ConvertSidToStringSidA(((TOKEN_USER *)buf)->User.Sid, &s) && !strcmp(s, owner);
  if (s) LocalFree(s);
  return same;
}

/* The person's own token at a higher integrity level. Their administrator group stays out of it. */
static HANDLE raised(HANDLE token) {
  TOKEN_MANDATORY_LABEL label = { { NULL, SE_GROUP_INTEGRITY } };
  HANDLE own = NULL;
  BOOL ok = DuplicateTokenEx(token, MAXIMUM_ALLOWED, NULL, SecurityImpersonation, TokenPrimary, &own) &&
            ConvertStringSidToSidW(L"S-1-16-12288", &label.Label.Sid) &&
            SetTokenInformation(own, TokenIntegrityLevel, &label, sizeof label + GetLengthSid(label.Label.Sid));
  if (!ok) note(L"input: raising the token failed", GetLastError());
  if (label.Label.Sid) LocalFree(label.Label.Sid);
  if (!ok && own) { CloseHandle(own); own = NULL; }
  return own;
}

/* Closing `input` asks the helper to let go of everything and end. */
static HANDLE start_helper(HANDLE token, HANDLE job, HANDLE *input) {
  WCHAR line[PATHS + 32], windows[PATHS], environment[PATHS * 4];
  SECURITY_ATTRIBUTES pass = { sizeof pass, NULL, TRUE }, closed = { sizeof closed, NULL, FALSE };
  STARTUPINFOW si = { sizeof si };
  PROCESS_INFORMATION pi = { 0 };
  HANDLE in = NULL, own = raised(token);
  int n;
  BOOL ok;
  *input = NULL;
  if (!own) return NULL;
  if (!CreatePipe(&in, input, &pass, 0)) { CloseHandle(own); return NULL; }
  SetHandleInformation(*input, HANDLE_FLAG_INHERIT, 0);
  /* Only Windows itself may touch the process. The label alone would already keep the person's other programs out. */
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(CLOSED, SDDL_REVISION_1, &closed.lpSecurityDescriptor, NULL)) note(L"input: no permissions for the helper", GetLastError());
  /* Nothing from the person's own variables. */
  GetWindowsDirectoryW(windows, PATHS);
  n = swprintf(environment, PATHS * 4, L"PATH=%ls\\System32", windows) + 1;
  n += swprintf(environment + n, PATHS * 4 - n, L"SystemRoot=%ls", windows) + 1;
  environment[n] = 0;
  swprintf(line, PATHS + 32, L"\"%ls\" input-press", exe);
  si.lpDesktop = L"winsta0\\default";
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = in;
  ok = CreateProcessAsUserW(own, exe, line, &closed, &closed, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, environment, folder, &si, &pi);
  if (!ok) note(L"input: starting the helper failed", GetLastError());
  if (closed.lpSecurityDescriptor) LocalFree(closed.lpSecurityDescriptor);
  CloseHandle(in);
  CloseHandle(own);
  if (!ok) { CloseHandle(*input); *input = NULL; return NULL; }
  AssignProcessToJobObject(job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  return pi.hProcess;
}

struct helper { DWORD session; HANDLE process, input; ULONGLONG since; };
/* So that a helper that cannot run does not fill the disk. */
static int notes = 20;

static void end_helper(struct helper *h) {
  if (h->input) CloseHandle(h->input);
  if (h->process) {
    DWORD code = 0;
    if (WaitForSingleObject(h->process, 2000) == WAIT_TIMEOUT) TerminateProcess(h->process, 1);
    else if (GetTickCount64() - h->since < 10000 && GetExitCodeProcess(h->process, &code) && code && notes-- > 0) note(L"input: the helper ended at once", code);
    CloseHandle(h->process);
  }
  memset(h, 0, sizeof *h);
}

static void look_after(struct helper *h, HANDLE job) {
  struct allowed a;
  PWTS_SESSION_INFOW all = NULL;
  DWORD count = 0, k;
  int i, spare;
  if (!read_list(&a) || !sessions(NULL, 0, 1, &all, &count)) { if (notes-- > 0) note(L"input: no list of devices or sessions", GetLastError()); return; }
  for (k = 0; k < count; k++) {
    HANDLE token = NULL;
    if (all[k].State != WTSActive) continue;
    for (i = 0, spare = -1; i < SESSIONS; i++) {
      if (h[i].process && h[i].session == all[k].SessionId) break;
      if (!h[i].process) spare = i;
    }
    if (i < SESSIONS || spare < 0) continue;
    if (!session_token(all[k].SessionId, &token)) {
      if (GetLastError() != ERROR_NO_TOKEN && notes-- > 0) note(L"input: no token for the session", GetLastError());
      continue;
    }
    if (belongs_to(token, a.owner) && (h[spare].process = start_helper(token, job, &h[spare].input))) { h[spare].session = all[k].SessionId; h[spare].since = GetTickCount64(); }
    CloseHandle(token);
  }
  free_sessions(all);
}

static void WINAPI service_main(DWORD argc, WCHAR **argv) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit = { 0 };
  struct helper helpers[SESSIONS] = { 0 };
  HANDLE job = CreateJobObjectW(NULL, NULL);
  int i;
  (void)argc; (void)argv;
  stopping = CreateEventW(NULL, TRUE, FALSE, NULL);
  changed = CreateEventW(NULL, FALSE, TRUE, NULL);
  if (!(handle = RegisterServiceCtrlHandlerExW(NAME, on_control, NULL))) return;
  limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof limit);
  if (!load_sessions()) SetEvent(stopping);
  report(SERVICE_RUNNING, 0);
  while (WaitForSingleObject(stopping, 0) == WAIT_TIMEOUT) {
    HANDLE wait[2 + SESSIONS] = { stopping, changed };
    DWORD n = 2, got;
    look_after(helpers, job);
    for (i = 0; i < SESSIONS; i++) if (helpers[i].process) wait[n++] = helpers[i].process;
    /* The timeout is for a session whose start failed, or whose message was missed. */
    got = WaitForMultipleObjects(n, wait, FALSE, 15000);
    for (i = 0; i < SESSIONS; i++) if (helpers[i].process && WaitForSingleObject(helpers[i].process, 0) == WAIT_OBJECT_0) end_helper(&helpers[i]);
    /* A helper that ends at once must not keep the processor busy. */
    if (got >= WAIT_OBJECT_0 + 2) WaitForSingleObject(stopping, 2000);
  }
  for (i = 0; i < SESSIONS; i++) end_helper(&helpers[i]);
  CloseHandle(job);
  report(SERVICE_STOPPED, 0);
}

int input_run(void) {
  SERVICE_TABLE_ENTRYW table[] = { { NAME, service_main }, { NULL, NULL } };
  own_paths();
  return StartServiceCtrlDispatcherW(table) ? OK : FAILED;
}

/* ---- The helper: pressing ---- */

/* One connection from the app. */
struct link {
  HANDLE pipe;
  char mine[KEY + 1];
  BCRYPT_KEY_HANDLE pair, secret;
  /* Events travel on two channels, and moves may arrive late. Each number counts once. */
  UINT32 last, last_ordered;
  LONG x, y, width, height;
  BYTE keys[512], buttons[5];
  int rest_x, rest_y, rest_zoom;
};
static struct link links[PIPES];
static struct allowed allowed;
static CRITICAL_SECTION pressing;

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
static void press(int n, INPUT *i) { if (n) SendInput((UINT)n, i, sizeof *i); }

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

static void let_go(struct link *l) {
  INPUT i;
  int k;
  for (k = 0; k < 512; k++) if (l->keys[k]) { put_key(&i, scan_at(k), FALSE); press(1, &i); }
  for (k = 0; k < 5; k++) if (l->buttons[k]) { put_button(&i, k, FALSE); press(1, &i); }
  memset(l->keys, 0, sizeof l->keys);
  memset(l->buttons, 0, sizeof l->buttons);
}

static UINT16 u16(const BYTE *b) { return (UINT16)(b[0] | b[1] << 8); }
static UINT32 u32(const BYTE *b) { return (UINT32)u16(b) | (UINT32)u16(b + 2) << 16; }

static void type_text(const BYTE *text, DWORD count) {
  INPUT i[4];
  DWORD k;
  for (k = 0; k < count; k++) {
    WCHAR c = u16(text + k * 2), next = k + 1 < count ? u16(text + k * 2 + 2) : 0;
    if (c == L'\r') { if (next == L'\n') continue; c = L'\n'; }
    if (c == L'\n' || c == L'\t') { put_key(&i[0], c == L'\n' ? 0x1C : 0x0F, TRUE); put_key(&i[1], c == L'\n' ? 0x1C : 0x0F, FALSE); press(2, i); }
    /* Characters such as emoji are two halves that belong together. */
    else if (c >= 0xD800 && c < 0xDC00 && next >= 0xDC00 && next < 0xE000) {
      put_unit(&i[0], c, TRUE); put_unit(&i[1], next, TRUE); put_unit(&i[2], c, FALSE); put_unit(&i[3], next, FALSE);
      press(4, i);
      k++;
    } else { put_unit(&i[0], c, TRUE); put_unit(&i[1], c, FALSE); press(2, i); }
  }
}

static void apply(struct link *l, UINT32 n, const BYTE *e, DWORD size) {
  INPUT i[3];
  int at, turn;
  if (!size) return;
  if (e[0] == 'm') {
    if (size != 5 || n <= l->last) return;
    l->last = n;
    put_move(l, &i[0], u16(e + 1), u16(e + 3));
    press(1, i);
    return;
  }
  if (n <= l->last_ordered) return;
  l->last_ordered = n;
  l->last = max(l->last, n);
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
      if ((turn = -units(&l->rest_y, (INT32)u32(e + 5), e[9]))) put_mouse(&i[at++], 0, 0, (DWORD)turn, MOUSEEVENTF_WHEEL);
      if ((turn = units(&l->rest_x, (INT32)u32(e + 1), e[9]))) put_mouse(&i[at++], 0, 0, (DWORD)turn, MOUSEEVENTF_HWHEEL);
      press(at, i);
      return;
    case 'z':
      /* Windows itself turns a pinch on a touchpad into the wheel with Ctrl for programs without touch support. */
      if (size != 5 || !(turn = -units(&l->rest_zoom, (INT32)u32(e + 1) * 10, FALSE))) return;
      put_key(&i[0], 0x1D, TRUE);
      put_mouse(&i[1], 0, 0, (DWORD)turn, MOUSEEVENTF_WHEEL);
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

/* ---- The helper: who may ---- */

static BCRYPT_ALG_HANDLE ecdh, ecdsa, sha256, aes;

static BOOL good(NTSTATUS s) { return s >= 0; }
static BOOL load_ciphers(void) {
  return good(BCryptOpenAlgorithmProvider(&ecdh, BCRYPT_ECDH_P256_ALGORITHM, NULL, 0)) && good(BCryptOpenAlgorithmProvider(&ecdsa, BCRYPT_ECDSA_P256_ALGORITHM, NULL, 0)) &&
         good(BCryptOpenAlgorithmProvider(&sha256, BCRYPT_SHA256_ALGORITHM, NULL, 0)) && good(BCryptOpenAlgorithmProvider(&aes, BCRYPT_AES_ALGORITHM, NULL, 0)) &&
         good(BCryptSetProperty(aes, BCRYPT_CHAINING_MODE, (BYTE *)BCRYPT_CHAIN_MODE_GCM, sizeof BCRYPT_CHAIN_MODE_GCM, 0));
}

static const char LETTERS[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
static void encode(char *out, const BYTE *in, int size) {
  UINT32 bits = 0;
  int have = 0, k;
  for (k = 0; k < size; k++)
    for (bits = bits << 8 | in[k], have += 8; have >= 6; have -= 6) *out++ = LETTERS[bits >> (have - 6) & 63];
  if (have) *out++ = LETTERS[bits << (6 - have) & 63];
  *out = 0;
}
static BOOL decode(BYTE *out, int size, const char *in, size_t length) {
  UINT32 bits = 0;
  int have = 0, n = 0;
  size_t k;
  for (k = 0; k < length; k++) {
    const char *at = in[k] ? strchr(LETTERS, in[k]) : NULL;
    if (!at) return FALSE;
    bits = bits << 6 | (UINT32)(at - LETTERS);
    if ((have += 6) >= 8) { if (n == size) return FALSE; have -= 8; out[n++] = (BYTE)(bits >> have); }
  }
  return n == size;
}

/* Windows checks that the point lies on the curve. */
static BCRYPT_KEY_HANDLE public_key(BCRYPT_ALG_HANDLE algorithm, ULONG magic, const char *text) {
  struct { BCRYPT_ECCKEY_BLOB head; BYTE point[64]; } blob = { { magic, 32 }, { 0 } };
  BYTE raw[65];
  BCRYPT_KEY_HANDLE k = NULL;
  if (!decode(raw, 65, text, KEY) || raw[0] != 4) return NULL;
  memcpy(blob.point, raw + 1, 64);
  return good(BCryptImportKeyPair(algorithm, NULL, BCRYPT_ECCPUBLIC_BLOB, &k, (BYTE *)&blob, sizeof blob, 0)) ? k : NULL;
}

/* A key for this one connection. */
static BOOL new_pair(struct link *l) {
  struct { BCRYPT_ECCKEY_BLOB head; BYTE point[64]; } blob;
  BYTE raw[65] = { 4 };
  ULONG n;
  if (!good(BCryptGenerateKeyPair(ecdh, &l->pair, 256, 0)) || !good(BCryptFinalizeKeyPair(l->pair, 0)) ||
      !good(BCryptExportKey(l->pair, NULL, BCRYPT_ECCPUBLIC_BLOB, (BYTE *)&blob, sizeof blob, &n, 0))) return FALSE;
  memcpy(raw + 1, blob.point, 64);
  encode(l->mine, raw, 65);
  return TRUE;
}

/* `body`: device key, the viewer's key for this connection, signature, one per line. */
static BOOL grant(struct link *l, const char *body, DWORD size) {
  char text[512];
  BYTE all[32 + sizeof text];
  const char *device = body, *theirs = body + KEY + 1, *sig = theirs + KEY + 1;
  BYTE hash[32], raw[64], key[32];
  BCRYPT_KEY_HANDLE k;
  BCRYPT_SECRET_HANDLE secret = NULL;
  BCryptBuffer part = { sizeof BCRYPT_SHA256_ALGORITHM, KDF_HASH_ALGORITHM, (void *)BCRYPT_SHA256_ALGORITHM };
  BCryptBufferDesc how = { BCRYPTBUFFER_VERSION, 1, &part };
  ULONG n;
  int i, length;
  BOOL ok = FALSE;
  if (l->secret || !l->pair || size != KEY * 2 + SIGNATURE + 2 || body[KEY] != '\n' || theirs[KEY] != '\n') return FALSE;
  for (i = 0; i < allowed.count && !ok; i++) ok = !memcmp(allowed.device[i], device, KEY);
  if (!ok) return FALSE;
  length = snprintf(text, sizeof text, "lremote-guard-v1\n%s\n%s\n%.*s", allowed.host, l->mine, KEY, theirs);
  if (!good(BCryptHash(sha256, NULL, 0, (BYTE *)text, (ULONG)length, hash, sizeof hash)) || !decode(raw, 64, sig, SIGNATURE)) return FALSE;
  if (!(k = public_key(ecdsa, BCRYPT_ECDSA_PUBLIC_P256_MAGIC, device))) return FALSE;
  ok = BCryptVerifySignature(k, NULL, hash, sizeof hash, raw, sizeof raw, 0) == 0;
  BCryptDestroyKey(k);
  if (!ok || !(k = public_key(ecdh, BCRYPT_ECDH_PUBLIC_P256_MAGIC, theirs))) return FALSE;
  /* The hash of the shared secret, and that hashed together with who and what this connection is. */
  memcpy(all + 32, text, (size_t)length);
  ok = good(BCryptSecretAgreement(l->pair, k, &secret, 0)) && good(BCryptDeriveKey(secret, BCRYPT_KDF_HASH, &how, all, 32, &n, 0)) && n == 32 &&
       good(BCryptHash(sha256, NULL, 0, all, 32 + (ULONG)length, key, sizeof key)) &&
       good(BCryptGenerateSymmetricKey(aes, &l->secret, NULL, 0, key, sizeof key, 0));
  SecureZeroMemory(key, sizeof key);
  SecureZeroMemory(all, sizeof all);
  if (secret) BCryptDestroySecret(secret);
  BCryptDestroyKey(k);
  return ok;
}

/* The number in the clear, the encrypted event, 16 bytes that prove it. */
static void event(struct link *l, BYTE *b, DWORD size) {
  BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO mode;
  BYTE nonce[12] = { 0 }, plain[4096];
  ULONG n = 0;
  if (!l->secret || size < 21 || size > sizeof plain) return;
  memcpy(nonce, b, 4);
  BCRYPT_INIT_AUTH_MODE_INFO(mode);
  mode.pbNonce = nonce; mode.cbNonce = sizeof nonce;
  mode.pbTag = b + size - 16; mode.cbTag = 16;
  if (!good(BCryptDecrypt(l->secret, b + 4, size - 20, &mode, NULL, 0, plain, sizeof plain, &n, 0))) return;
  EnterCriticalSection(&pressing);
  apply(l, u32(b), plain, n);
  LeaveCriticalSection(&pressing);
}

/* ---- The helper: the pipe ---- */

static BOOL read_all(HANDLE pipe, BYTE *b, DWORD size) {
  DWORD n;
  for (; size; b += n, size -= n) if (!ReadFile(pipe, b, size, &n, NULL) || !n) return FALSE;
  return TRUE;
}
/* Two bytes of length, a letter for the kind, the rest. */
static BOOL say(HANDLE pipe, BYTE kind, const void *body, DWORD size) {
  BYTE b[128] = { (BYTE)(size + 1), 0, kind };
  DWORD n;
  memcpy(b + 3, body, size);
  return WriteFile(pipe, b, size + 3, &n, NULL);
}

enum { GRANT = 1, RECTANGLE = 2, EVENT = 3, HELLO = 1, DECISION = 2 };

static void serve(struct link *l) {
  BYTE head[2], b[4200];
  DWORD size;
  if (!new_pair(l) || !say(l->pipe, HELLO, l->mine, KEY)) return;
  while (read_all(l->pipe, head, 2) && (size = u16(head)) && size <= sizeof b && read_all(l->pipe, b, size)) {
    if (b[0] == EVENT) event(l, b + 1, size - 1);
    else if (b[0] == RECTANGLE && size == 17) {
      EnterCriticalSection(&pressing);
      let_go(l);
      l->x = (LONG)u32(b + 1); l->y = (LONG)u32(b + 5);
      l->width = min(100000, (LONG)u32(b + 9)); l->height = min(100000, (LONG)u32(b + 13));
      LeaveCriticalSection(&pressing);
    } else if (b[0] == GRANT) {
      BYTE yes = (BYTE)grant(l, (char *)b + 1, size - 1);
      if (!say(l->pipe, DECISION, &yes, 1)) return;
    }
  }
}

static DWORD WINAPI wait_for_app(void *which) {
  struct link *l = which;
  for (;;) {
    HANDLE pipe = l->pipe;
    if (ConnectNamedPipe(pipe, NULL) || GetLastError() == ERROR_PIPE_CONNECTED) serve(l);
    else Sleep(1000);
    EnterCriticalSection(&pressing);
    let_go(l);
    if (l->pair) BCryptDestroyKey(l->pair);
    if (l->secret) BCryptDestroyKey(l->secret);
    memset(l, 0, sizeof *l);
    l->pipe = pipe;
    LeaveCriticalSection(&pressing);
    DisconnectNamedPipe(pipe);
  }
  return 0;
}

int input_press(void) {
  WCHAR name[64], text[512], who[128];
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, FALSE };
  DWORD session = 0, n;
  BYTE b;
  int k;
  own_paths();
  /* Windows starts a process with the usual permissions of its account, whatever the service asked for. */
  if (ConvertStringSecurityDescriptorToSecurityDescriptorW(CLOSED, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL)) {
    SetKernelObjectSecurity(GetCurrentProcess(), DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION, sa.lpSecurityDescriptor);
    LocalFree(sa.lpSecurityDescriptor);
  }
  if (!read_list(&allowed) || !my_sid(who, 128)) return NO_LIST;
  if (!load_ciphers()) return NO_CIPHERS;
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  InitializeCriticalSection(&pressing);
  ProcessIdToSessionId(GetCurrentProcessId(), &session);
  swprintf(name, 64, L"\\\\.\\pipe\\LRemoteInput.%lu", session);
  /* For this person's programs only, at the ordinary level; not over the network. */
  swprintf(text, 512, L"D:P(A;;GA;;;SY)(A;;GRGW;;;%ls)S:(ML;;NW;;;ME)", who);
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL)) return NO_PIPE;
  for (k = 0; k < PIPES; k++) {
    links[k].pipe = CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX | (k ? 0 : FILE_FLAG_FIRST_PIPE_INSTANCE), PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPES, 4096, 65536, 0, &sa);
    if (links[k].pipe == INVALID_HANDLE_VALUE) return NO_PIPE;
  }
  for (k = 0; k < PIPES; k++) CloseHandle(CreateThread(NULL, 0, wait_for_app, &links[k], 0, NULL));
  /* The service closes the other end when it stops. */
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &b, 1, &n, NULL) && n) ;
  EnterCriticalSection(&pressing);
  for (k = 0; k < PIPES; k++) let_go(&links[k]);
  return OK;
}
