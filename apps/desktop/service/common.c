/* What service.c and input.c share. */
#include "common.h"
#include <aclapi.h>
#include <sddl.h>
#include <shellapi.h>
#include <stdio.h>

WCHAR self[PATHS], log_folder[PATHS];

void join(WCHAR *out, const WCHAR *a, const WCHAR *b) { swprintf(out, PATHS, L"%ls\\%ls", a, b); }
/* A record for the person looking after the PC. Ordinary programs can read it but not change it. */
void note(const WCHAR *what, DWORD error) {
  WCHAR path[PATHS];
  SYSTEMTIME t;
  FILE *f;
  join(path, log_folder, L"setup.log");
  if (!(f = _wfopen(path, L"a, ccs=UTF-8"))) return;
  GetSystemTime(&t);
  fwprintf(f, L"%04d-%02d-%02d %02d:%02d:%02d %ls (%lu)\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, what, error);
  fclose(f);
}

BOOL exists(const WCHAR *path) { return GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES; }

/* ---- Files ---- */

/* Never follows links: a link is removed, what it points to stays. */
BOOL delete_tree(const WCHAR *dir) {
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
BOOL move_soon(const WCHAR *from, const WCHAR *to) {
  int k;
  for (k = 0; k < 40; k++) {
    if (MoveFileExW(from, to, 0)) return TRUE;
    if (GetLastError() != ERROR_ACCESS_DENIED && GetLastError() != ERROR_SHARING_VIOLATION) return FALSE;
    Sleep(250);
  }
  return FALSE;
}

BOOL delete_soon(const WCHAR *dir) {
  int k;
  for (k = 0; k < 40 && !delete_tree(dir); k++) Sleep(250);
  return !exists(dir);
}

BOOL same_content(const WCHAR *a, const WCHAR *b) {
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
BOOL copy_file(const WCHAR *from, const WCHAR *to, BOOL check) {
  DWORD a = GetFileAttributesW(from);
  if (a == INVALID_FILE_ATTRIBUTES || (a & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) return FALSE;
  return CopyFileW(from, to, FALSE) && (!check || same_content(from, to));
}

/* ---- Permissions ---- */

BOOL make_folder(const WCHAR *path, const WCHAR *more) {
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

/* ---- Services, seen from outside ---- */

SC_HANDLE open_service(const WCHAR *name, DWORD access) {
  SC_HANDLE m = OpenSCManagerW(NULL, NULL, SC_MANAGER_CONNECT), s;
  if (!m) return NULL;
  s = OpenServiceW(m, name, access);
  CloseServiceHandle(m);
  return s;
}

int service_state(const WCHAR *name) {
  SERVICE_STATUS st;
  SC_HANDLE s = open_service(name, SERVICE_QUERY_STATUS);
  BOOL ok;
  if (!s) return GetLastError() == ERROR_SERVICE_DOES_NOT_EXIST ? NONE : FAILED;
  ok = QueryServiceStatus(s, &st);
  CloseServiceHandle(s);
  return !ok ? FAILED : st.dwCurrentState == SERVICE_RUNNING ? OK : STOPPED;
}

BOOL stop_service(const WCHAR *name) {
  SERVICE_STATUS st = { 0 };
  SERVICE_STATUS_PROCESS now = { 0 };
  DWORD n;
  int k;
  HANDLE p = NULL;
  SC_HANDLE s = open_service(name, SERVICE_STOP | SERVICE_QUERY_STATUS);
  if (!s) return FALSE;
  if (QueryServiceStatusEx(s, SC_STATUS_PROCESS_INFO, (BYTE *)&now, sizeof now, &n) && now.dwProcessId) p = OpenProcess(SYNCHRONIZE, FALSE, now.dwProcessId);
  ControlService(s, SERVICE_CONTROL_STOP, &st);
  for (k = 0; k < 300 && QueryServiceStatus(s, &st) && st.dwCurrentState != SERVICE_STOPPED; k++) Sleep(100);
  CloseServiceHandle(s);
  /* It says "stopped" a moment before it ends, and until then its file cannot be moved or deleted. */
  if (p) { WaitForSingleObject(p, 10000); CloseHandle(p); }
  return st.dwCurrentState == SERVICE_STOPPED;
}

BOOL remove_service(const WCHAR *name) {
  SC_HANDLE s = open_service(name, DELETE);
  BOOL ok = s && (DeleteService(s) || GetLastError() == ERROR_SERVICE_MARKED_FOR_DELETE);
  if (s) CloseServiceHandle(s);
  return ok;
}

/* ---- Asking for administrator rights ---- */

BOOL elevated(void) {
  HANDLE t;
  TOKEN_ELEVATION e = { 0 };
  DWORD n;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) return FALSE;
  GetTokenInformation(t, TokenElevation, &e, sizeof e, &n);
  CloseHandle(t);
  return e.TokenIsElevated != 0;
}

BOOL my_sid(WCHAR *out, size_t size) {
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
int as_administrator(int argc, WCHAR **argv) {
  WCHAR line[COMMAND] = L"", sid[128];
  SHELLEXECUTEINFOW x = { sizeof x };
  DWORD code = FAILED;
  int k;
  if (!my_sid(sid, 128)) return FAILED;
  add_argument(line, COMMAND, L"--for");
  add_argument(line, COMMAND, sid);
  for (k = 1; k < argc; k++) if (!add_argument(line, COMMAND, argv[k])) return USAGE;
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

