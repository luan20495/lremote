#ifndef LREMOTE_COMMON_H
#define LREMOTE_COMMON_H
#include <windows.h>
#include <wchar.h>

#define PATHS 1024
/* Room for a command line with the keys of many devices. */
#define COMMAND 8192

/* Exit codes; src/main/service.ts turns them into words. */
enum { OK = 0, FAILED = 1, USAGE = 2, DECLINED = 3, STOPPED = 10, NONE = 11, COPY = 20, SERVICE = 21, NOT_STARTED = 22, ALREADY = 23 };

/* This program, and the folder for setup.log. */
extern WCHAR self[PATHS], log_folder[PATHS];

void join(WCHAR *out, const WCHAR *a, const WCHAR *b);
void note(const WCHAR *what, DWORD error);
BOOL exists(const WCHAR *path);
BOOL delete_tree(const WCHAR *dir);
BOOL delete_soon(const WCHAR *dir);
BOOL move_soon(const WCHAR *from, const WCHAR *to);
BOOL copy_file(const WCHAR *from, const WCHAR *to, BOOL check);
BOOL make_folder(const WCHAR *path, const WCHAR *more);
SC_HANDLE open_service(const WCHAR *name, DWORD access);
int service_state(const WCHAR *name);
BOOL stop_service(const WCHAR *name);
BOOL remove_service(const WCHAR *name);
BOOL elevated(void);
BOOL my_sid(WCHAR *out, size_t size);
int as_administrator(int argc, WCHAR **argv);

/* check.c, which has the ciphers of Windows */
BOOL sha1(const void *data, ULONG size, BYTE out[20]);

/* input.c */
int input_command(const WCHAR *owner, int argc, WCHAR **argv);
void input_paths(const WCHAR *program_files);
int input_state(void);
int input_run(void);
int input_press(void);
int input_check(void);
int input_off(void);
#endif
