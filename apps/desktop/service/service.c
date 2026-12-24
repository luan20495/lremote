/*
 * LRemoteService.exe: runs the LRemote server from the moment Windows starts, before anyone signs in.
 *
 *   on <server data> <settings file> <app folder>   install, copy the data, start
 *   off                                             stop, hand the data back, remove
 *   update <app folder>                             replace the program files with those of the app
 *   config <settings file>                          use new settings and restart
 *   state                                           exit code only: running, stopped or not installed
 *   run                                             used by Windows itself
 *
 * The first four need administrator rights and ask for them with the usual Windows prompt.
 *
 * What runs all the time has no such rights. Windows starts this file under a virtual account, NT SERVICE\LRemoteServer,
 * which can write only to its own data folder. It has no connection to the network or to the screen; it starts the
 * server, which is LRemoteServer.exe acting as plain Node.js, restarts it if it dies, and closes it on shutdown.
 *
 * Folders:
 *   %ProgramFiles%\LRemote Server       the program; ordinary programs cannot change it
 *   %ProgramData%\LRemote\data          accounts and keys; only the service and administrators
 *   %ProgramData%\LRemote\control       requests from the app; also the person who turned the service on
 *   %ProgramData%\LRemote\handover      after `off`: the data, for the app to take back
 */
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <bcrypt.h>
#include <stdio.h>
#include <wchar.h>

#define NAME L"LRemoteServer"
#define TITLE L"LRemote Server"
#define ACCOUNT L"NT SERVICE\\" NAME
#define PORT L"8787"
#define PATHS 1024

enum { OK = 0, FAILED = 1, USAGE = 2, DECLINED = 3, STOPPED = 10, NONE = 11, COPY = 20, SERVICE = 21, NOT_STARTED = 22, ALREADY = 23 };

static WCHAR program[PATHS], home[PATHS], data[PATHS], control[PATHS], handover[PATHS], self[PATHS];

static void join(WCHAR *out, const WCHAR *a, const WCHAR *b) { swprintf(out, PATHS, L"%ls\\%ls", a, b); }

/* A record for the person looking after the PC. Ordinary programs can read it but not change it. */
static void note(const WCHAR *what, DWORD error) {
  WCHAR path[PATHS];
  SYSTEMTIME t;
  FILE *f;
  join(path, program, L"setup.log");
  if (!(f = _wfopen(path, L"a, ccs=UTF-8"))) return;
  GetSystemTime(&t);
  fwprintf(f, L"%04d-%02d-%02d %02d:%02d:%02d %ls (%lu)\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, what, error);
  fclose(f);
}

static BOOL exists(const WCHAR *path) { return GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES; }

/* ---- Files ---- */

/* Never follows links: a link is removed, what it points to stays. */
static BOOL delete_tree(const WCHAR *dir) {
  WCHAR path[PATHS];
  WIN32_FIND_DATAW f;
  HANDLE h;
  DWORD a = GetFileAttributesW(dir);
  if (a == INVALID_FILE_ATTRIBUTES) return TRUE;
  if (!(a & FILE_ATTRIBUTE_DIRECTORY)) return SetFileAttributesW(dir, FILE_ATTRIBUTE_NORMAL) && DeleteFileW(dir);
  if (a & FILE_ATTRIBUTE_REPARSE_POINT) return RemoveDirectoryW(dir);
  join(path, dir, L"*");
  if ((h = FindFirstFileW(path, &f)) != INVALID_HANDLE_VALUE) {
    do {
      if (!wcscmp(f.cFileName, L".") || !wcscmp(f.cFileName, L"..")) continue;
      join(path, dir, f.cFileName);
      delete_tree(path);
    } while (FindNextFileW(h, &f));
    FindClose(h);
  }
  return RemoveDirectoryW(dir);
}

/* Antivirus software can hold a file for a moment after its program has ended. */
static BOOL move_soon(const WCHAR *from, const WCHAR *to) {
  int k;
  for (k = 0; k < 40; k++) {
    if (MoveFileExW(from, to, 0)) return TRUE;
    if (GetLastError() != ERROR_ACCESS_DENIED && GetLastError() != ERROR_SHARING_VIOLATION) return FALSE;
    Sleep(250);
  }
  return FALSE;
}

static BOOL delete_soon(const WCHAR *dir) {
  int k;
  for (k = 0; k < 40 && !delete_tree(dir); k++) Sleep(250);
  return !exists(dir);
}

static BOOL same_content(const WCHAR *a, const WCHAR *b) {
  static BYTE x[65536], y[65536];
  DWORD n = 0, m = 0;
  BOOL same = FALSE;
  HANDLE f = CreateFileW(a, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  HANDLE g = CreateFileW(b, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  if (f != INVALID_HANDLE_VALUE && g != INVALID_HANDLE_VALUE)
    do {
      same = ReadFile(f, x, sizeof x, &n, NULL) && ReadFile(g, y, sizeof y, &m, NULL) && n == m && !memcmp(x, y, n);
    } while (same && n);
  if (f != INVALID_HANDLE_VALUE) CloseHandle(f);
  if (g != INVALID_HANDLE_VALUE) CloseHandle(g);
  return same;
}

/* A new file takes its permissions from the folder it lands in, not from the original. */
static BOOL copy_file(const WCHAR *from, const WCHAR *to, BOOL check) {
  DWORD a = GetFileAttributesW(from);
  if (a == INVALID_FILE_ATTRIBUTES || (a & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) return FALSE;
  return CopyFileW(from, to, FALSE) && (!check || same_content(from, to));
}

static BOOL copy_tree(const WCHAR *from, const WCHAR *to, BOOL check) {
  WCHAR a[PATHS], b[PATHS];
  WIN32_FIND_DATAW f;
  HANDLE h;
  BOOL ok = TRUE;
  if (!CreateDirectoryW(to, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) return FALSE;
  join(a, from, L"*");
  if ((h = FindFirstFileW(a, &f)) == INVALID_HANDLE_VALUE) return FALSE;
  do {
    if (!wcscmp(f.cFileName, L".") || !wcscmp(f.cFileName, L"..")) continue;
    if (f.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) { ok = FALSE; break; }
    join(a, from, f.cFileName);
    join(b, to, f.cFileName);
    ok = f.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY ? copy_tree(a, b, check) : copy_file(a, b, check);
  } while (ok && FindNextFileW(h, &f));
  FindClose(h);
  return ok;
}

/* The parts of the app that Node mode needs: the files next to the program, and resources. */
static BOOL copy_program(const WCHAR *app, const WCHAR *to) {
  WCHAR a[PATHS], b[PATHS];
  WIN32_FIND_DATAW f;
  HANDLE h;
  BOOL ok = TRUE, found = FALSE;
  if (!CreateDirectoryW(to, NULL)) return FALSE;
  join(a, app, L"*");
  if ((h = FindFirstFileW(a, &f)) == INVALID_HANDLE_VALUE) return FALSE;
  do {
    if (f.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY || !_wcsnicmp(f.cFileName, L"Uninstall", 9)) continue;
    join(a, app, f.cFileName);
    /* Another name than the app's own, so that installers looking for a running LRemote.exe do not find this one. */
    if (!_wcsicmp(f.cFileName, L"LRemote.exe")) { found = TRUE; join(b, to, L"LRemoteServer.exe"); }
    else join(b, to, f.cFileName);
    ok = copy_file(a, b, FALSE);
  } while (ok && FindNextFileW(h, &f));
  FindClose(h);
  join(a, app, L"resources");
  join(b, to, L"resources");
  ok = ok && found && copy_tree(a, b, FALSE);
  join(b, to, L"LRemoteService.exe");
  return ok && copy_file(self, b, FALSE);
}

/* ---- Permissions ---- */

/* Windows derives a service's identity from its name, so it is known before the service exists. */
static BOOL service_sid(WCHAR *out, size_t size) {
  WCHAR upper[] = NAME;
  BYTE hash[20];
  DWORD *p = (DWORD *)hash;
  BCRYPT_ALG_HANDLE sha = NULL;
  BOOL ok;
  CharUpperW(upper);
  ok = BCryptOpenAlgorithmProvider(&sha, BCRYPT_SHA1_ALGORITHM, NULL, 0) >= 0 &&
       BCryptHash(sha, NULL, 0, (BYTE *)upper, (ULONG)(wcslen(upper) * sizeof(WCHAR)), hash, sizeof hash) >= 0;
  if (sha) BCryptCloseAlgorithmProvider(sha, 0);
  return ok && swprintf(out, size, L"S-1-5-80-%lu-%lu-%lu-%lu-%lu", p[0], p[1], p[2], p[3], p[4]) > 0;
}

static BOOL make_folder(const WCHAR *path, const WCHAR *more) {
  WCHAR text[1024];
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, FALSE };
  BOOL ok;
  /* Protected: nothing is inherited from ProgramData, where every user may create folders. */
  swprintf(text, 1024, L"O:BAG:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)%ls", more);
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL)) return FALSE;
  ok = CreateDirectoryW(path, &sa);
  LocalFree(sa.lpSecurityDescriptor);
  return ok;
}

/* Lets one more person in, down to the last file. */
static BOOL allow(const WCHAR *path, const WCHAR *more) {
  WCHAR text[1024];
  PSECURITY_DESCRIPTOR sd;
  PACL list = NULL;
  BOOL there, usual, ok;
  swprintf(text, 1024, L"D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)%ls", more);
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sd, NULL)) return FALSE;
  ok = GetSecurityDescriptorDacl(sd, &there, &list, &usual) &&
       SetNamedSecurityInfoW((WCHAR *)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, NULL, NULL, list, NULL) == ERROR_SUCCESS;
  LocalFree(sd);
  return ok;
}

static BOOL make_home(const WCHAR *owner) {
  WCHAR old[PATHS], svc[128], more[512];
  if (!service_sid(svc, 128)) return FALSE;
  /* Someone else may have created this folder in advance, so never reuse one: keep the last one aside and make our own. */
  if (exists(home)) {
    swprintf(old, PATHS, L"%ls.old", home);
    delete_tree(old);
    if (!MoveFileExW(home, old, 0)) return FALSE;
  }
  swprintf(more, 512, L"(A;;0x1200a9;;;%ls)(A;;0x1200a9;;;%ls)", owner, svc);
  if (!make_folder(home, more)) return FALSE;
  swprintf(more, 512, L"(A;OICI;0x1301bf;;;%ls)", svc);
  if (!make_folder(data, more)) return FALSE;
  swprintf(more, 512, L"(A;OICI;0x1301bf;;;%ls)(A;OICI;0x1301bf;;;%ls)", svc, owner);
  return make_folder(control, more);
}

/* ---- Other programs ---- */

static BOOL run_tool(const WCHAR *arguments) {
  WCHAR line[PATHS * 2], system[PATHS];
  STARTUPINFOW si = { sizeof si };
  PROCESS_INFORMATION pi;
  DWORD code = 1;
  GetSystemDirectoryW(system, PATHS);
  swprintf(line, PATHS * 2, L"\"%ls\\netsh.exe\" %ls", system, arguments);
  if (!CreateProcessW(NULL, line, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, system, &si, &pi)) return FALSE;
  WaitForSingleObject(pi.hProcess, 30000);
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return code == 0;
}

/* Windows asks nobody when a service starts listening, it just blocks it. On networks marked public, only neighbours get in. */
static void firewall(BOOL open) {
  WCHAR a[PATHS * 2];
  run_tool(L"advfirewall firewall delete rule name=\"" TITLE L"\"");
  if (!open) return;
  swprintf(a, PATHS * 2, L"advfirewall firewall add rule name=\"" TITLE L"\" dir=in action=allow program=\"%ls\\LRemoteServer.exe\" protocol=TCP localport=" PORT L" profile=domain,private", program);
  if (!run_tool(a)) note(L"firewall: private rule failed", 0);
  swprintf(a, PATHS * 2, L"advfirewall firewall add rule name=\"" TITLE L"\" dir=in action=allow program=\"%ls\\LRemoteServer.exe\" protocol=TCP localport=" PORT L" profile=public remoteip=localsubnet", program);
  if (!run_tool(a)) note(L"firewall: public rule failed", 0);
}

/* ---- The service, seen from outside ---- */

static SC_HANDLE open_service(DWORD access) {
  SC_HANDLE m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT), s;
  if (!m) return NULL;
  s = OpenServiceW(m, NAME, access);
  CloseServiceHandle(m);
  return s;
}

static int state(void) {
  SERVICE_STATUS st;
  SC_HANDLE s = open_service(SERVICE_QUERY_STATUS);
  BOOL ok;
  if (!s) return GetLastError() == ERROR_SERVICE_DOES_NOT_EXIST ? NONE : FAILED;
  ok = QueryServiceStatus(s, &st);
  CloseServiceHandle(s);
  return !ok ? FAILED : st.dwCurrentState == SERVICE_RUNNING ? OK : STOPPED;
}

static BOOL stop_service(void) {
  SERVICE_STATUS st = { 0 };
  SERVICE_STATUS_PROCESS now = { 0 };
  DWORD n;
  int k;
  HANDLE p = NULL;
  SC_HANDLE s = open_service(SERVICE_STOP | SERVICE_QUERY_STATUS);
  if (!s) return FALSE;
  if (QueryServiceStatusEx(s, SC_STATUS_PROCESS_INFO, (BYTE *)&now, sizeof now, &n) && now.dwProcessId) p = OpenProcess(SYNCHRONIZE, FALSE, now.dwProcessId);
  ControlService(s, SERVICE_CONTROL_STOP, &st);
  for (k = 0; k < 300 && QueryServiceStatus(s, &st) && st.dwCurrentState != SERVICE_STOPPED; k++) Sleep(100);
  CloseServiceHandle(s);
  /* It says "stopped" a moment before it ends, and until then its file cannot be moved or deleted. */
  if (p) { WaitForSingleObject(p, 10000); CloseHandle(p); }
  return st.dwCurrentState == SERVICE_STOPPED;
}

/* Done when the server says it is listening. The first start can be slow while antivirus software looks at every file. */
static BOOL start_service(void) {
  WCHAR ready[PATHS], bad[PATHS];
  int k;
  BOOL ok;
  SC_HANDLE s = open_service(SERVICE_START);
  if (!s) return FALSE;
  join(ready, control, L"status.json");
  join(bad, control, L"failed.txt");
  DeleteFileW(ready);
  DeleteFileW(bad);
  ok = StartServiceW(s, 0, NULL) || GetLastError() == ERROR_SERVICE_ALREADY_RUNNING;
  if (!ok) note(L"start failed", GetLastError());
  CloseServiceHandle(s);
  for (k = 0; ok && k < 900; k++) {
    if (exists(ready)) return TRUE;
    if (exists(bad)) break;
    Sleep(100);
  }
  if (ok) note(L"the server did not come up; see service.log", 0);
  return FALSE;
}

static BOOL create_service(void) {
  WCHAR line[PATHS + 32];
  SC_ACTION again[] = { { SC_ACTION_RESTART, 5000 }, { SC_ACTION_RESTART, 30000 }, { SC_ACTION_RESTART, 60000 } };
  SERVICE_FAILURE_ACTIONSW fail = { 86400, NULL, NULL, 3, again };
  SERVICE_DESCRIPTIONW about = { L"Runs the LRemote server for this account's devices, also before anyone signs in. Turn it off in LRemote's settings." };
  SERVICE_SID_INFO sid = { SERVICE_SID_TYPE_UNRESTRICTED };
  SERVICE_REQUIRED_PRIVILEGES_INFOW few = { L"SeChangeNotifyPrivilege\0" };
  SC_HANDLE m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CREATE_SERVICE), s = NULL;
  swprintf(line, PATHS + 32, L"\"%ls\\LRemoteService.exe\" run", program);
  if (m) s = CreateServiceW(m, NAME, TITLE, SERVICE_CHANGE_CONFIG | SERVICE_START, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START,
                            SERVICE_ERROR_NORMAL, line, NULL, NULL, NULL, ACCOUNT, NULL);
  if (!s) note(L"CreateService failed", GetLastError());
  if (m) CloseServiceHandle(m);
  if (!s) return FALSE;
  ChangeServiceConfig2W(s, SERVICE_CONFIG_DESCRIPTION, &about);
  ChangeServiceConfig2W(s, SERVICE_CONFIG_FAILURE_ACTIONS, &fail);
  ChangeServiceConfig2W(s, SERVICE_CONFIG_SERVICE_SID_INFO, &sid);
  if (!ChangeServiceConfig2W(s, SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO, &few)) note(L"could not drop privileges", GetLastError());
  CloseServiceHandle(s);
  return TRUE;
}

static BOOL remove_service(void) {
  SC_HANDLE s = open_service(DELETE);
  BOOL ok = s && (DeleteService(s) || GetLastError() == ERROR_SERVICE_MARKED_FOR_DELETE);
  if (s) CloseServiceHandle(s);
  return ok;
}

/* ---- Commands with administrator rights ---- */

static int turn_on(const WCHAR *owner, const WCHAR *from, const WCHAR *settings, const WCHAR *app) {
  WCHAR to[PATHS];
  int code = OK;
  if (state() != NONE) return ALREADY;
  delete_tree(program);
  join(to, data, L"server.env.txt");
  if (!copy_program(app, program)) { note(L"copying the program failed", GetLastError()); code = COPY; }
  else if (!make_home(owner)) { note(L"creating the data folder failed", GetLastError()); code = COPY; }
  else if (!copy_tree(from, data, TRUE) || (exists(settings) && !copy_file(settings, to, TRUE))) { note(L"copying the data failed", GetLastError()); code = COPY; }
  else if (!create_service()) code = SERVICE;
  else {
    firewall(TRUE);
    if (start_service()) return OK;
    code = NOT_STARTED;
    stop_service();
    remove_service();
    firewall(FALSE);
  }
  /* The original data was never touched, so removing the copy loses nothing. */
  delete_tree(home);
  return code;
}

static int turn_off(const WCHAR *owner) {
  WCHAR more[256];
  if (state() == NONE) return NONE;
  if (!stop_service()) { note(L"the service did not stop", GetLastError()); return SERVICE; }
  delete_tree(handover);
  swprintf(more, 256, L"(A;OICI;0x1301bf;;;%ls)", owner);
  /* Closed while it is filled: with access, the person's programs could swap a folder for a link and have us write elsewhere. */
  if (!make_folder(handover, L"") || !copy_tree(data, handover, TRUE) || !allow(handover, more)) {
    note(L"handing the data back failed", GetLastError());
    delete_tree(handover);
    start_service();
    return COPY;
  }
  if (!remove_service()) { note(L"DeleteService failed", GetLastError()); delete_tree(handover); start_service(); return SERVICE; }
  firewall(FALSE);
  delete_tree(control);
  delete_tree(data);
  /* When the uninstaller calls the copy in this folder, that one file has to stay. */
  if (_wcsnicmp(self, program, wcslen(program))) delete_soon(program); else delete_tree(program);
  return OK;
}

static int update(const WCHAR *app) {
  WCHAR old[PATHS], next[PATHS];
  if (state() == NONE) return NONE;
  swprintf(old, PATHS, L"%ls.old", program);
  swprintf(next, PATHS, L"%ls.new", program);
  delete_tree(old);
  delete_tree(next);
  if (!copy_program(app, next)) { delete_tree(next); note(L"copying the new version failed", GetLastError()); return COPY; }
  if (!stop_service()) { delete_tree(next); return SERVICE; }
  if (!move_soon(program, old)) { delete_tree(next); start_service(); return COPY; }
  if (move_soon(next, program) && start_service()) { delete_tree(old); return OK; }
  /* Back to the version that worked. */
  stop_service();
  delete_soon(program);
  move_soon(old, program);
  delete_tree(next);
  note(L"the new version did not start; went back", 0);
  start_service();
  return NOT_STARTED;
}

static int configure(const WCHAR *settings) {
  WCHAR now[PATHS], old[PATHS];
  BOOL had;
  if (state() == NONE) return NONE;
  join(now, data, L"server.env.txt");
  join(old, data, L"server.env.bak");
  had = CopyFileW(now, old, FALSE);
  if (!stop_service()) return SERVICE;
  if (!copy_file(settings, now, TRUE)) { if (had) CopyFileW(old, now, FALSE); start_service(); return COPY; }
  if (start_service()) { DeleteFileW(old); return OK; }
  stop_service();
  if (had) MoveFileExW(old, now, MOVEFILE_REPLACE_EXISTING); else DeleteFileW(now);
  start_service();
  return NOT_STARTED;
}

/* ---- Asking for administrator rights ---- */

static BOOL elevated(void) {
  HANDLE t;
  TOKEN_ELEVATION e = { 0 };
  DWORD n;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) return FALSE;
  GetTokenInformation(t, TokenElevation, &e, sizeof e, &n);
  CloseHandle(t);
  return e.TokenIsElevated != 0;
}

static BOOL my_sid(WCHAR *out, size_t size) {
  BYTE buf[256];
  HANDLE t;
  DWORD n;
  WCHAR *s = NULL;
  BOOL ok;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) return FALSE;
  ok = GetTokenInformation(t, TokenUser, buf, sizeof buf, &n) && ConvertSidToStringSidW(((TOKEN_USER *)buf)->User.Sid, &s) && wcslen(s) < size;
  if (ok) wcscpy(out, s);
  if (s) LocalFree(s);
  CloseHandle(t);
  return ok;
}

/* Appends one argument so that CommandLineToArgv reads it back unchanged. */
static BOOL add_argument(WCHAR *line, size_t size, const WCHAR *a) {
  size_t n = wcslen(line), slashes = 0;
  if (n + wcslen(a) * 2 + 4 > size) return FALSE;
  if (n) line[n++] = L' ';
  line[n++] = L'"';
  for (; *a; a++) {
    if (*a == L'\\') slashes++;
    else {
      /* Backslashes before a quote count double. */
      if (*a == L'"') for (slashes++; slashes; slashes--) line[n++] = L'\\';
      slashes = 0;
    }
    line[n++] = *a;
  }
  while (slashes--) line[n++] = L'\\';
  line[n++] = L'"';
  line[n] = 0;
  return TRUE;
}

/* `owner` goes along because another administrator may type the password for this person. */
static int as_administrator(int argc, WCHAR **argv) {
  WCHAR line[PATHS * 4] = L"", sid[128];
  SHELLEXECUTEINFOW x = { sizeof x };
  DWORD code = FAILED;
  int k;
  if (!my_sid(sid, 128)) return FAILED;
  add_argument(line, PATHS * 4, L"--for");
  add_argument(line, PATHS * 4, sid);
  for (k = 1; k < argc; k++) if (!add_argument(line, PATHS * 4, argv[k])) return USAGE;
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
  x.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
  x.lpVerb = L"runas";
  x.lpFile = self;
  x.lpParameters = line;
  x.nShow = SW_HIDE;
  if (!ShellExecuteExW(&x)) return GetLastError() == ERROR_CANCELLED ? DECLINED : FAILED;
  WaitForSingleObject(x.hProcess, INFINITE);
  GetExitCodeProcess(x.hProcess, &code);
  CloseHandle(x.hProcess);
  return (int)code;
}

/* ---- The service, from inside ---- */

static SERVICE_STATUS_HANDLE handle;
static HANDLE stopping;

static void report(DWORD now, DWORD wait) {
  SERVICE_STATUS s = { SERVICE_WIN32_OWN_PROCESS, now, now == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_PRESHUTDOWN : 0, NO_ERROR, 0, 0, wait };
  SetServiceStatus(handle, &s);
}

static DWORD WINAPI on_control(DWORD what, DWORD type, void *more, void *context) {
  (void)type; (void)more; (void)context;
  if (what == SERVICE_CONTROL_STOP || what == SERVICE_CONTROL_PRESHUTDOWN) {
    report(SERVICE_STOP_PENDING, 25000);
    SetEvent(stopping);
    return NO_ERROR;
  }
  return what == SERVICE_CONTROL_INTERROGATE ? NO_ERROR : ERROR_CALL_NOT_IMPLEMENTED;
}

static HANDLE open_log(void) {
  WCHAR path[PATHS], old[PATHS];
  WIN32_FILE_ATTRIBUTE_DATA a;
  SECURITY_ATTRIBUTES pass = { sizeof pass, NULL, TRUE };
  join(path, data, L"service.log");
  join(old, data, L"service.old.log");
  if (GetFileAttributesExW(path, GetFileExInfoStandard, &a) && a.nFileSizeLow > 1000000) MoveFileExW(path, old, MOVEFILE_REPLACE_EXISTING);
  return CreateFileW(path, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &pass, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
}

/* Closing `input` is the signal to shut down properly. */
static HANDLE start_server(HANDLE job, HANDLE *input) {
  WCHAR exe[PATHS], line[PATHS * 2], path[PATHS];
  SECURITY_ATTRIBUTES pass = { sizeof pass, NULL, TRUE };
  STARTUPINFOW si = { sizeof si };
  PROCESS_INFORMATION pi;
  HANDLE in = NULL, log = open_log();
  BOOL ok;
  *input = NULL;
  join(path, control, L"status.json");
  DeleteFileW(path);
  if (!CreatePipe(&in, input, &pass, 0)) return NULL;
  SetHandleInformation(*input, HANDLE_FLAG_INHERIT, 0);
  join(exe, program, L"LRemoteServer.exe");
  swprintf(line, PATHS * 2, L"\"%ls\" \"%ls\\resources\\app.asar\\dist\\service.mjs\"", exe, program);
  SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE", L"1");
  SetEnvironmentVariableW(L"NODE_OPTIONS", NULL);
  SetEnvironmentVariableW(L"LREMOTE_HOME", home);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = in;
  si.hStdOutput = si.hStdError = log;
  /* Suspended, so it cannot start anything of its own before it belongs to the job that ends with this process. */
  ok = CreateProcessW(exe, line, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, data, &si, &pi);
  CloseHandle(in);
  if (log != INVALID_HANDLE_VALUE) CloseHandle(log);
  if (!ok) { CloseHandle(*input); *input = NULL; return NULL; }
  AssignProcessToJobObject(job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  return pi.hProcess;
}

static void WINAPI service_main(DWORD argc, WCHAR **argv) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit = { 0 };
  HANDLE job = CreateJobObjectW(NULL, NULL), input;
  DWORD wait = 1000;
  (void)argc; (void)argv;
  stopping = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (!(handle = RegisterServiceCtrlHandlerExW(NAME, on_control, NULL))) return;
  report(SERVICE_RUNNING, 0);
  limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof limit);
  /* Nobody can reach a sleeping server. The display may still turn off. */
  SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
  while (WaitForSingleObject(stopping, 0) == WAIT_TIMEOUT) {
    ULONGLONG since = GetTickCount64();
    HANDLE p = start_server(job, &input);
    HANDLE both[] = { stopping, p };
    if (p) {
      if (WaitForMultipleObjects(2, both, FALSE, INFINITE) == WAIT_OBJECT_0) {
        CloseHandle(input);
        input = NULL;
        if (WaitForSingleObject(p, 20000) == WAIT_TIMEOUT) TerminateJobObject(job, 1);
      }
      if (input) CloseHandle(input);
      CloseHandle(p);
    }
    wait = GetTickCount64() - since > 60000 ? 1000 : min(wait * 2, 60000);
    WaitForSingleObject(stopping, wait);
  }
  CloseHandle(job);
  report(SERVICE_STOPPED, 0);
}

/* ---- */

int wmain(int argc, WCHAR **argv) {
  SERVICE_TABLE_ENTRYW table[] = { { NAME, service_main }, { NULL, NULL } };
  WCHAR *folder = NULL, owner[128];
  PSID sid = NULL;
  WCHAR *cmd;
  int need;
  /* This file starts from a folder that other programs can write to, so load system libraries only from the system. */
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
  GetModuleFileNameW(NULL, self, PATHS);
  if (FAILED(SHGetKnownFolderPath(&FOLDERID_ProgramFiles, 0, NULL, &folder))) return FAILED;
  join(program, folder, TITLE);
  if (FAILED(SHGetKnownFolderPath(&FOLDERID_ProgramData, 0, NULL, &folder))) return FAILED;
  join(home, folder, L"LRemote");
  join(data, home, L"data");
  join(control, home, L"control");
  join(handover, home, L"handover");

  if (argc == 2 && !wcscmp(argv[1], L"run")) return StartServiceCtrlDispatcherW(table) ? OK : FAILED;
  if (argc == 2 && !wcscmp(argv[1], L"state")) return state();
  if (!my_sid(owner, 128)) return FAILED;
  if (argc > 3 && !wcscmp(argv[1], L"--for")) {
    /* Goes into the permissions, so make sure it is an identity and nothing else. */
    if (!ConvertStringSidToSidW(argv[2], &sid)) return USAGE;
    LocalFree(sid);
    if (wcslen(argv[2]) >= 128 || wcsncmp(argv[2], L"S-1-", 4) || wcspbrk(argv[2], L"();")) return USAGE;
    wcscpy(owner, argv[2]);
    argv += 2;
    argc -= 2;
    if (!elevated()) return DECLINED;
  } else if (argc > 1 && !elevated()) return as_administrator(argc, argv);
  cmd = argc > 1 ? argv[1] : L"";
  need = !wcscmp(cmd, L"on") ? 5 : !wcscmp(cmd, L"off") ? 2 : !wcscmp(cmd, L"update") || !wcscmp(cmd, L"config") ? 3 : 0;
  if (!need || argc != need) return USAGE;
  if (need == 5) return turn_on(owner, argv[2], argv[3], argv[4]);
  if (need == 2) return turn_off(owner);
  return cmd[0] == L'u' ? update(argv[2]) : configure(argv[2]);
}
