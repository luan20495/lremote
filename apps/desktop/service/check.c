/*
 * The gatekeeper, `LRemoteInput.exe input-check`: decides whose events reach the mouse and keyboard.
 *
 * It runs with the ordinary token of the person who turned this on, at the integrity level "high", and is the only part
 * that listens to other programs. The app connects to its named pipe and passes on what the controlling device sent.
 * Any program of the same person could do that, so nothing the app says is believed: the device signs in here with its
 * device key, and every event is encrypted for this process. What is left is handed to the hands, press.c, over a pipe
 * that the service made and nobody else can open. Pictures of the secure desktop come back the same way, and only a
 * connection whose device has signed in gets them.
 */
#include "input.h"
#include <bcrypt.h>
#include <sddl.h>
#include <stdio.h>

struct link {
  HANDLE pipe, reading, writing;
  CRITICAL_SECTION turn;    /* one writer at a time */
  char mine[KEY + 1];
  BCRYPT_KEY_HANDLE pair, secret;
};
static struct link links[LINKS];
static struct allowed allowed;
static HANDLE hands;
static CRITICAL_SECTION telling;

static void tell(BYTE kind, struct link *l, const void *body, DWORD size) {
  BOOL ok;
  EnterCriticalSection(&telling);
  ok = pass(hands, kind, (BYTE)(l - links), body, size);
  LeaveCriticalSection(&telling);
  /* Without hands there is nothing to guard; the service starts both again. */
  if (!ok) ExitProcess(NO_PARTNER);
}

/* ---- Who may ---- */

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
  BYTE nonce[12] = { 0 }, plain[4200];
  ULONG n = 0;
  if (!l->secret || size < 21 || size > 4096) return;
  memcpy(nonce, b, 4);
  BCRYPT_INIT_AUTH_MODE_INFO(mode);
  mode.pbNonce = nonce; mode.cbNonce = sizeof nonce;
  mode.pbTag = b + size - 16; mode.cbTag = 16;
  if (!good(BCryptDecrypt(l->secret, b + 4, size - 20, &mode, NULL, 0, plain, 4096, &n, 0))) return;
  memmove(plain + 4, plain, n);
  memcpy(plain, b, 4);
  tell(PRESS, l, plain, n + 4);
}

/* ---- The pipe to the app ---- */

/* Reading and writing go on side by side, which a pipe allows only with overlapped calls. */
static BOOL finish(HANDLE pipe, OVERLAPPED *o, BOOL started, DWORD wait, DWORD *n) {
  if (!started && GetLastError() != ERROR_IO_PENDING) return FALSE;
  if (WaitForSingleObject(o->hEvent, wait) != WAIT_OBJECT_0) CancelIoEx(pipe, o);
  return GetOverlappedResult(pipe, o, n, TRUE) && *n;
}
static BOOL hear(struct link *l, BYTE *b, DWORD size) {
  DWORD n;
  for (; size; b += n, size -= n) {
    OVERLAPPED o = { .hEvent = l->reading };
    if (!finish(l->pipe, &o, ReadFile(l->pipe, b, size, NULL, &o), INFINITE, &n)) return FALSE;
  }
  return TRUE;
}
/* Two bytes of length, a number for the kind, the rest. An app that stops reading is cut off. */
static BOOL say(struct link *l, BYTE kind, const void *body, DWORD size) {
  static const DWORD patience = 5000;
  BYTE b[CHUNK + 3];
  DWORD n, at;
  BOOL ok = TRUE;
  b[0] = (BYTE)(size + 1); b[1] = (BYTE)((size + 1) >> 8); b[2] = kind;
  memcpy(b + 3, body, size);
  EnterCriticalSection(&l->turn);
  for (at = 0; ok && at < size + 3; at += n) {
    OVERLAPPED o = { .hEvent = l->writing };
    ok = finish(l->pipe, &o, WriteFile(l->pipe, b + at, size + 3 - at, NULL, &o), patience, &n);
  }
  LeaveCriticalSection(&l->turn);
  if (!ok) CancelIoEx(l->pipe, NULL);
  return ok;
}

enum { FROM_GRANT = 1, FROM_AREA = 2, FROM_EVENT = 3, FROM_WANT = 4, FROM_NAME = 5 };
enum { TO_HELLO = 1, TO_DECISION = 2, TO_SECURE = 3, TO_PICTURE = 4, TO_PIXELS = 5, TO_STOP = 6 };

static void serve(struct link *l) {
  BYTE head[2], b[4200], area[16] = { 0 }, name[200];
  DWORD size, named = 0;
  if (!new_pair(l) || !say(l, TO_HELLO, l->mine, KEY)) return;
  while (hear(l, head, 2) && (size = u16(head)) && size <= sizeof b && hear(l, b, size)) {
    if (b[0] == FROM_EVENT) event(l, b + 1, size - 1);
    else if (b[0] == FROM_AREA && size == 17) {
      memcpy(area, b + 1, 16);
      if (l->secret) tell(AREA, l, area, 16);
    } else if (b[0] == FROM_NAME && size - 1 <= sizeof name) {
      memcpy(name, b + 1, named = size - 1);
    } else if (b[0] == FROM_WANT) {
      if (l->secret) tell(WANT, l, b, 0);
    } else if (b[0] == FROM_GRANT) {
      BYTE yes = (BYTE)grant(l, (char *)b + 1, size - 1);
      if (yes) {
        tell(OPEN, l, b, 0);
        tell(NAME_OF_VIEWER, l, name, named);
        tell(AREA, l, area, 16);
      }
      if (!say(l, TO_DECISION, &yes, 1)) return;
    }
  }
}

static DWORD WINAPI wait_for_app(void *which) {
  struct link *l = which;
  for (;;) {
    OVERLAPPED o = { .hEvent = l->reading };
    DWORD n;
    BOOL there = ConnectNamedPipe(l->pipe, &o) || GetLastError() == ERROR_PIPE_CONNECTED;
    if (!there && GetLastError() == ERROR_IO_PENDING) there = GetOverlappedResult(l->pipe, &o, &n, TRUE);
    if (there) serve(l); else Sleep(1000);
    if (l->secret) tell(GONE, l, &o, 0);
    /* Nobody may be sending a picture while the keys go away. */
    EnterCriticalSection(&l->turn);
    if (l->pair) BCryptDestroyKey(l->pair);
    if (l->secret) BCryptDestroyKey(l->secret);
    l->pair = l->secret = NULL;
    DisconnectNamedPipe(l->pipe);
    LeaveCriticalSection(&l->turn);
  }
  return 0;
}

/* Brings what the hands say to the connection it is for. */
static DWORD WINAPI from_hands(void *pipe) {
  static BYTE b[CHUNK + 16];
  BYTE head[6];
  DWORD size;
  while (read_all(pipe, head, 6) && (size = u32(head)) <= sizeof b && head[5] < LINKS && (!size || read_all(pipe, b, size))) {
    struct link *l = &links[head[5]];
    BYTE kind = head[4] == SECURE ? TO_SECURE : head[4] == PICTURE ? TO_PICTURE : head[4] == PIXELS ? TO_PIXELS : head[4] == STOP ? TO_STOP : 0;
    if (kind && l->secret) say(l, kind, b, size);
  }
  ExitProcess(NO_PARTNER);
}

int input_check(void) {
  WCHAR name[64], text[512], who[128];
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, FALSE };
  DWORD session = 0, n;
  BYTE b;
  int k;
  own_paths();
  if (!read_list(&allowed) || !my_sid(who, 128)) return NO_LIST;
  if (!load_ciphers()) return NO_CIPHERS;
  InitializeCriticalSection(&telling);
  hands = GetStdHandle(STD_OUTPUT_HANDLE);
  ProcessIdToSessionId(GetCurrentProcessId(), &session);
  swprintf(name, 64, L"\\\\.\\pipe\\LRemoteInput.%lu", session);
  /* For this person's programs only, at the ordinary level; not over the network. */
  swprintf(text, 512, L"D:P(A;;GA;;;SY)(A;;GRGW;;;%ls)S:(ML;;NW;;;ME)", who);
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL)) return NO_PIPE;
  for (k = 0; k < LINKS; k++) {
    struct link *l = &links[k];
    InitializeCriticalSection(&l->turn);
    l->reading = CreateEventW(NULL, TRUE, FALSE, NULL);
    l->writing = CreateEventW(NULL, TRUE, FALSE, NULL);
    l->pipe = CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (k ? 0 : FILE_FLAG_FIRST_PIPE_INSTANCE), PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, LINKS, 262144, 65536, 0, &sa);
    if (l->pipe == INVALID_HANDLE_VALUE) return NO_PIPE;
  }
  for (k = 0; k < LINKS; k++) CloseHandle(CreateThread(NULL, 0, wait_for_app, &links[k], 0, NULL));
  CloseHandle(CreateThread(NULL, 0, from_hands, GetStdHandle(STD_ERROR_HANDLE), 0, NULL));
  /* The service closes the other end when it stops. The hands notice that this process is gone, and let go. */
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &b, 1, &n, NULL) && n) ;
  return OK;
}
