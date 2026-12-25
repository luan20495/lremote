/*
 * Mouse and keyboard where the app itself cannot reach: windows with administrator rights, Windows' administrator
 * prompts and the lock screen.
 *
 *   input-on <this machine's key> <device key>...   install or replace, with the devices that may use it
 *   input-off                                       remove
 *   input-state                                     exit code only
 *   input-run                                       the service, used by Windows itself
 *   input-check, input-press                        the two programs that the service starts
 *
 * Windows drops input that a program sends to a window with more rights than its own, so the app alone can never click
 * there. This part is off until the person at the machine turns it on and answers Windows' own prompt.
 *
 * The service runs as LocalSystem and does one thing: it keeps two small programs running in the desktop session of the
 * person who turned it on. check.c listens to the app and lets in only the devices on the list; it runs as LocalService,
 * which can do little, out of reach of ordinary programs. press.c presses the keys as LocalSystem and listens to nobody
 * but check.c. None of the three uses the network.
 *
 *   %ProgramFiles%\LRemote Input\LRemoteInput.exe   a copy of this file
 *   %ProgramFiles%\LRemote Input\devices.txt        who turned it on, this machine's key, and the devices allowed in
 *   %ProgramFiles%\LRemote Input\session-1.txt      the public key by which the app knows the gatekeeper of that session
 */
#include "input.h"
#include <sddl.h>
#include <stdio.h>
#include <wtsapi32.h>

#define NAME L"LRemoteInput"
#define SESSIONS 8
/* Of both programs' processes. Only Windows itself may touch it; administrators may see that it runs. */
#define CLOSED L"D:P(A;;GA;;;SY)(A;;0x1000;;;BA)S:(ML;;NWNRNX;;;HI)"

static WCHAR folder[PATHS], exe[PATHS], list[PATHS];

static void paths(void) {
  join(exe, folder, L"LRemoteInput.exe");
  join(list, folder, L"devices.txt");
}
void input_paths(const WCHAR *program_files) { join(folder, program_files, L"LRemote Input"); paths(); }
/* For the two that run from there. */
void own_paths(void) {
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

BOOL read_list(struct allowed *a) {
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

static BOOL at_level(HANDLE token, const WCHAR *level) {
  TOKEN_MANDATORY_LABEL label = { { NULL, SE_GROUP_INTEGRITY } };
  BOOL ok = ConvertStringSidToSidW(level, &label.Label.Sid) && SetTokenInformation(token, TokenIntegrityLevel, &label, sizeof label + GetLengthSid(label.Label.Sid));
  if (label.Label.Sid) LocalFree(label.Label.Sid);
  return ok;
}

/* LocalService, an account of Windows itself that can do little, in the session of the person, without its privileges. */
static HANDLE small_token(DWORD session) {
  HANDLE whole = NULL, less = NULL;
  BOOL ok = LogonUserW(L"LocalService", L"NT AUTHORITY", NULL, LOGON32_LOGON_SERVICE, LOGON32_PROVIDER_DEFAULT, &whole) &&
            CreateRestrictedToken(whole, DISABLE_MAX_PRIVILEGE, 0, NULL, 0, NULL, 0, NULL, &less) &&
            SetTokenInformation(less, TokenSessionId, &session, sizeof session) && at_level(less, L"S-1-16-12288");
  if (!ok) note(L"input: preparing the gatekeeper's token failed", GetLastError());
  if (whole) CloseHandle(whole);
  if (!ok && less) { CloseHandle(less); less = NULL; }
  return less;
}

/* This service's own rights, LocalSystem, in the session of the person, without the privileges. */
static HANDLE own_token(DWORD session) {
  HANDLE mine = NULL, less = NULL;
  BOOL ok = OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mine) &&
            CreateRestrictedToken(mine, DISABLE_MAX_PRIVILEGE, 0, NULL, 0, NULL, 0, NULL, &less) &&
            SetTokenInformation(less, TokenSessionId, &session, sizeof session);
  if (!ok) note(L"input: preparing the token failed", GetLastError());
  if (mine) CloseHandle(mine);
  if (!ok && less) { CloseHandle(less); less = NULL; }
  return less;
}

/* Starts this file again in another role. The three handles go to the new process and to nobody else. */
static HANDLE start_role(HANDLE token, HANDLE job, const WCHAR *role, WCHAR *desktop, HANDLE in, HANDLE out, HANDLE error) {
  WCHAR line[PATHS + 32], windows[PATHS], environment[PATHS * 4];
  SECURITY_ATTRIBUTES closed = { sizeof closed, NULL, FALSE };
  STARTUPINFOW si = { sizeof si };
  PROCESS_INFORMATION pi = { 0 };
  HANDLE given[] = { in, out, error };
  int n, k;
  BOOL ok;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(CLOSED, SDDL_REVISION_1, &closed.lpSecurityDescriptor, NULL)) {
    note(L"input: no permissions for the helper", GetLastError());
    return NULL;
  }
  /* Nothing from the person's own variables. */
  GetWindowsDirectoryW(windows, PATHS);
  n = swprintf(environment, PATHS * 4, L"PATH=%ls\\System32", windows) + 1;
  n += swprintf(environment + n, PATHS * 4 - n, L"SystemRoot=%ls", windows) + 1;
  environment[n] = 0;
  swprintf(line, PATHS + 32, L"\"%ls\" %ls", exe, role);
  si.lpDesktop = desktop;
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = in; si.hStdOutput = out; si.hStdError = error;
  for (k = 0; k < 3; k++) if (given[k]) SetHandleInformation(given[k], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
  ok = CreateProcessAsUserW(token, exe, line, &closed, &closed, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, environment, folder, &si, &pi);
  if (!ok) note(L"input: starting a helper failed", GetLastError());
  for (k = 0; k < 3; k++) if (given[k]) SetHandleInformation(given[k], HANDLE_FLAG_INHERIT, 0);
  LocalFree(closed.lpSecurityDescriptor);
  if (!ok) return NULL;
  AssignProcessToJobObject(job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  return pi.hProcess;
}

/* The two programs of one session: check.c and press.c. Closing `input` asks them to let go of everything and end. */
struct helper { DWORD session; HANDLE process, hands, input; ULONGLONG since; };
/* So that a helper that cannot run does not fill the disk. */
static int notes = 20;

static void ended(HANDLE p, const WCHAR *what, ULONGLONG since) {
  DWORD code = 0;
  if (!p) return;
  if (WaitForSingleObject(p, 2000) == WAIT_TIMEOUT) TerminateProcess(p, 1);
  else if (GetTickCount64() - since < 10000 && GetExitCodeProcess(p, &code) && code && notes-- > 0) note(what, code);
  CloseHandle(p);
}
/* Where the app looks for the gatekeeper's key. Only administrators can write there. */
static void session_file(WCHAR path[PATHS], DWORD session) {
  WCHAR name[32];
  swprintf(name, 32, L"session-%lu.txt", session);
  join(path, folder, name);
}

static void end_helper(struct helper *h) {
  WCHAR path[PATHS];
  if (h->input) CloseHandle(h->input);
  ended(h->process, L"input: the gatekeeper ended at once", h->since);
  ended(h->hands, L"input: the hands ended at once", h->since);
  session_file(path, h->session);
  DeleteFileW(path);
  memset(h, 0, sizeof *h);
}

static BOOL introduce(DWORD session, HANDLE to) {
  WCHAR path[PATHS];
  BYTE private_half[PRIVATE];
  char public_half[KEY + 1];
  DWORD n = 0, m = 0;
  HANDLE f;
  if (!new_identity(private_half, public_half)) return FALSE;
  session_file(path, session);
  f = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
  if (f != INVALID_HANDLE_VALUE) { WriteFile(f, public_half, KEY, &n, NULL); CloseHandle(f); }
  WriteFile(to, private_half, PRIVATE, &m, NULL);
  SecureZeroMemory(private_half, sizeof private_half);
  return n == KEY && m == PRIVATE;
}

static void start_helper(struct helper *h, DWORD session, HANDLE job) {
  HANDLE small = small_token(session), mine = own_token(session), pipes[6] = { NULL };
  int k;
  h->session = session;
  h->since = GetTickCount64();
  /* The service holds one end, so that it can say stop; then the way there and the way back between the two. */
  if (small && mine && CreatePipe(&pipes[0], &pipes[1], NULL, 0) && CreatePipe(&pipes[2], &pipes[3], NULL, 65536) && CreatePipe(&pipes[4], &pipes[5], NULL, 1 << 20) &&
      introduce(session, pipes[1])) {
    h->hands = start_role(mine, job, L"input-press", L"winsta0\\default", pipes[2], pipes[5], NULL);
    /* It shows and sees nothing, so it gets an empty desktop. The person's is closed to LocalService. */
    if (h->hands) h->process = start_role(small, job, L"input-check", L"", pipes[0], pipes[3], pipes[4]);
    h->input = pipes[1];
    pipes[1] = NULL;
  }
  for (k = 0; k < 6; k++) if (pipes[k]) CloseHandle(pipes[k]);
  if (small) CloseHandle(small);
  if (mine) CloseHandle(mine);
  if (!h->process) end_helper(h);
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
    if (belongs_to(token, a.owner)) start_helper(&h[spare], all[k].SessionId, job);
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
    HANDLE wait[2 + SESSIONS * 2] = { stopping, changed };
    DWORD n = 2, got;
    look_after(helpers, job);
    for (i = 0; i < SESSIONS; i++) if (helpers[i].process) { wait[n++] = helpers[i].process; wait[n++] = helpers[i].hands; }
    /* The timeout is for a session whose start failed, or whose message was missed. */
    got = WaitForMultipleObjects(n, wait, FALSE, 15000);
    /* One is of no use without the other. */
    for (i = 0; i < SESSIONS; i++)
      if (helpers[i].process && (WaitForSingleObject(helpers[i].process, 0) == WAIT_OBJECT_0 || WaitForSingleObject(helpers[i].hands, 0) == WAIT_OBJECT_0)) end_helper(&helpers[i]);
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

/* ---- For the two programs ---- */

BOOL read_all(HANDLE pipe, void *to, DWORD size) {
  BYTE *b = to;
  DWORD n;
  for (; size; b += n, size -= n) if (!ReadFile(pipe, b, size, &n, NULL) || !n) return FALSE;
  return TRUE;
}
BOOL pass(HANDLE pipe, BYTE kind, BYTE link, const void *body, DWORD size) {
  BYTE head[6] = { (BYTE)size, (BYTE)(size >> 8), (BYTE)(size >> 16), (BYTE)(size >> 24), kind, link };
  DWORD n;
  return WriteFile(pipe, head, sizeof head, &n, NULL) && (!size || WriteFile(pipe, body, size, &n, NULL));
}
