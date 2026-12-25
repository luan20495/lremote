/*
 * The gatekeeper, `LRemoteInput.exe input-check`: decides whose events reach the mouse and keyboard.
 *
 * It runs as LocalService without privileges, at the integrity level "high", and is the only part that listens to other
 * programs. Not as the person: their programs could then change what C: means for it. The app connects to its named pipe and passes on what the controlling device sent.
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
  char vouched[KEY + 1];    /* a device that one on the list has approved, directly or through others */
};
static struct link links[LINKS];
static struct allowed allowed;
static HANDLE hands;
static CRITICAL_SECTION telling;
/* Until then nobody signs in, because the person at the machine pressed the sign. */
static volatile ULONGLONG not_before;
#define PAUSE 30000

static void tell(BYTE kind, struct link *l, const void *body, DWORD size) {
  BOOL ok;
  EnterCriticalSection(&telling);
  ok = pass(hands, kind, (BYTE)(l - links), body, size);
  LeaveCriticalSection(&telling);
  /* Without hands there is nothing to guard; the service starts both again. */
  if (!ok) ExitProcess(NO_PARTNER);
}

/* ---- Who may ---- */

/* By hand, because a bcrypt.dll next to this file would win over the one of the system when it is an ordinary import. */
#define CIPHERS(F) F(OpenAlgorithmProvider) F(SetProperty) F(GenerateKeyPair) F(FinalizeKeyPair) F(ExportKey) F(ImportKeyPair) F(DestroyKey) \
  F(Hash) F(SignHash) F(VerifySignature) F(SecretAgreement) F(DeriveKey) F(DestroySecret) F(GenerateSymmetricKey) F(Decrypt)
#define F(name) __typeof__(&BCrypt##name) name;
static struct { CIPHERS(F) } bcrypt;
#undef F

static BCRYPT_ALG_HANDLE ecdh, ecdsa, sha256, aes;
/* Proves to the app that this is the gatekeeper. */
static BCRYPT_KEY_HANDLE identity;

static BOOL good(NTSTATUS s) { return s >= 0; }
static BOOL load_ciphers(void) {
  static BOOL loaded;
  HMODULE m;
  if (loaded) return TRUE;
  m = LoadLibraryExW(L"bcrypt.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (!m) return FALSE;
#define F(name) if (!(bcrypt.name = (void *)GetProcAddress(m, "BCrypt" #name))) return FALSE;
  CIPHERS(F)
#undef F
  return loaded = good(bcrypt.OpenAlgorithmProvider(&ecdh, BCRYPT_ECDH_P256_ALGORITHM, NULL, 0)) && good(bcrypt.OpenAlgorithmProvider(&ecdsa, BCRYPT_ECDSA_P256_ALGORITHM, NULL, 0)) &&
         good(bcrypt.OpenAlgorithmProvider(&sha256, BCRYPT_SHA256_ALGORITHM, NULL, 0)) && good(bcrypt.OpenAlgorithmProvider(&aes, BCRYPT_AES_ALGORITHM, NULL, 0)) &&
         good(bcrypt.SetProperty(aes, BCRYPT_CHAINING_MODE, (BYTE *)BCRYPT_CHAIN_MODE_GCM, sizeof BCRYPT_CHAIN_MODE_GCM, 0));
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
  return good(bcrypt.ImportKeyPair(algorithm, NULL, BCRYPT_ECCPUBLIC_BLOB, &k, (BYTE *)&blob, sizeof blob, 0)) ? k : NULL;
}

BOOL sha1(const void *data, ULONG size, BYTE out[20]) {
  BCRYPT_ALG_HANDLE a;
  BOOL ok = load_ciphers() && good(bcrypt.OpenAlgorithmProvider(&a, BCRYPT_SHA1_ALGORITHM, NULL, 0));
  return ok && good(bcrypt.Hash(a, NULL, 0, (BYTE *)data, size, out, 20));
}

static BOOL new_pair(BCRYPT_ALG_HANDLE algorithm, BCRYPT_KEY_HANDLE *pair, char public_half[KEY + 1]) {
  struct { BCRYPT_ECCKEY_BLOB head; BYTE point[64]; } blob;
  BYTE raw[65] = { 4 };
  ULONG n;
  if (!good(bcrypt.GenerateKeyPair(algorithm, pair, 256, 0)) || !good(bcrypt.FinalizeKeyPair(*pair, 0)) ||
      !good(bcrypt.ExportKey(*pair, NULL, BCRYPT_ECCPUBLIC_BLOB, (BYTE *)&blob, sizeof blob, &n, 0))) return FALSE;
  memcpy(raw + 1, blob.point, 64);
  encode(public_half, raw, 65);
  return TRUE;
}

/* In the service. */
BOOL new_identity(BYTE private_half[PRIVATE], char public_half[KEY + 1]) {
  BCRYPT_KEY_HANDLE pair = NULL;
  ULONG n = 0;
  BOOL ok = load_ciphers() && new_pair(ecdsa, &pair, public_half) &&
            good(bcrypt.ExportKey(pair, NULL, BCRYPT_ECCPRIVATE_BLOB, private_half, PRIVATE, &n, 0)) && n == PRIVATE;
  if (pair) bcrypt.DestroyKey(pair);
  return ok;
}

/* The key for this one connection, signed. */
static BOOL greeting(struct link *l, char text[KEY + SIGNATURE + 1]) {
  char all[32 + KEY];
  BYTE hash[32], raw[64];
  ULONG n;
  int length;
  if (!new_pair(ecdh, &l->pair, l->mine)) return FALSE;
  length = snprintf(all, sizeof all, "lremote-gatekeeper-v1\n%s", l->mine);
  if (!good(bcrypt.Hash(sha256, NULL, 0, (BYTE *)all, (ULONG)length, hash, sizeof hash)) || !good(bcrypt.SignHash(identity, NULL, hash, sizeof hash, raw, sizeof raw, &n, 0))) return FALSE;
  strcpy(text, l->mine);
  encode(text + KEY, raw, sizeof raw);
  return TRUE;
}

static BOOL is_listed(const char *key) {
  int i;
  for (i = 0; i < allowed.count; i++) if (!memcmp(allowed.device[i], key, KEY)) return TRUE;
  return FALSE;
}
static BOOL signed_by(const char *key, const char *text, int length, const char *sig) {
  BYTE hash[32], raw[64];
  BCRYPT_KEY_HANDLE k;
  BOOL ok;
  if (length < 0 || !good(bcrypt.Hash(sha256, NULL, 0, (BYTE *)text, (ULONG)length, hash, sizeof hash)) || !decode(raw, 64, sig, SIGNATURE)) return FALSE;
  if (!(k = public_key(ecdsa, BCRYPT_ECDSA_PUBLIC_P256_MAGIC, key))) return FALSE;
  ok = bcrypt.VerifySignature(k, NULL, hash, sizeof hash, raw, sizeof raw, 0) == 0;
  bcrypt.DestroyKey(k);
  return ok;
}

/*
 * A device that was approved after the list was written gets in too, without an administrator, if a device on the list
 * signed its approval, or signed for one that did. This machine's own key does not count: any program of the person here
 * could sign with it. `body`: the account and the key of a device on the list, then the id, key and approval of each next one, one per
 * line. The texts are those of approvalMessage() in packages/protocol/src/crypto.ts, under both names the app has had.
 */
#define VOUCHED_MOST 16
static void vouch(struct link *l, char *body) {
  static const char *names[] = { "noidesk", "lremote" };
  char text[400], *more = NULL, *account = strtok_s(body, "\n", &more), *by = strtok_s(NULL, "\n", &more), *id, *key, *sig;
  int k, n;
  BOOL ok;
  l->vouched[0] = 0;
  if (!account || strlen(account) > 64 || !by || strlen(by) != KEY || !is_listed(by)) return;
  for (n = 0; n < VOUCHED_MOST && (id = strtok_s(NULL, "\n", &more)); n++, by = key) {
    key = strtok_s(NULL, "\n", &more);
    sig = strtok_s(NULL, "\n", &more);
    if (!sig || strlen(id) > 64 || strlen(key) != KEY || strlen(sig) != SIGNATURE || !strcmp(by, allowed.host)) return;
    for (k = 0, ok = FALSE; k < 2 && !ok; k++) ok = signed_by(by, text, snprintf(text, sizeof text, "%s-approve-v1\n%s\n%s\n%s", names[k], account, id, key), sig);
    if (!ok) return;
  }
  if (n && !strtok_s(NULL, "\n", &more) && strcmp(by, allowed.host)) strcpy(l->vouched, by);
}

/* `body`: device key, the viewer's key for this connection, signature, one per line. */
static BOOL grant(struct link *l, const char *body, DWORD size) {
  char text[512];
  BYTE all[32 + sizeof text];
  const char *device = body, *theirs = body + KEY + 1, *sig = theirs + KEY + 1;
  BYTE key[32];
  char device_key[KEY + 1] = "";
  BCRYPT_KEY_HANDLE k;
  BCRYPT_SECRET_HANDLE secret = NULL;
  BCryptBuffer part = { sizeof BCRYPT_SHA256_ALGORITHM, KDF_HASH_ALGORITHM, (void *)BCRYPT_SHA256_ALGORITHM };
  BCryptBufferDesc how = { BCRYPTBUFFER_VERSION, 1, &part };
  ULONG n;
  int length;
  BOOL ok;
  if (l->secret || !l->pair || size != KEY * 2 + SIGNATURE + 2 || body[KEY] != '\n' || theirs[KEY] != '\n') return FALSE;
  if (!is_listed(device) && memcmp(l->vouched, device, KEY)) return FALSE;
  memcpy(device_key, device, KEY);
  length = snprintf(text, sizeof text, "lremote-guard-v1\n%s\n%s\n%.*s", allowed.host, l->mine, KEY, theirs);
  if (!signed_by(device_key, text, length, sig) || !(k = public_key(ecdh, BCRYPT_ECDH_PUBLIC_P256_MAGIC, theirs))) return FALSE;
  /* The hash of the shared secret, and that hashed together with who and what this connection is. */
  memcpy(all + 32, text, (size_t)length);
  ok = good(bcrypt.SecretAgreement(l->pair, k, &secret, 0)) && good(bcrypt.DeriveKey(secret, BCRYPT_KDF_HASH, &how, all, 32, &n, 0)) && n == 32 &&
       good(bcrypt.Hash(sha256, NULL, 0, all, 32 + (ULONG)length, key, sizeof key)) &&
       good(bcrypt.GenerateSymmetricKey(aes, &l->secret, NULL, 0, key, sizeof key, 0));
  SecureZeroMemory(key, sizeof key);
  SecureZeroMemory(all, sizeof all);
  if (secret) bcrypt.DestroySecret(secret);
  bcrypt.DestroyKey(k);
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
  if (!good(bcrypt.Decrypt(l->secret, b + 4, size - 20, &mode, NULL, 0, plain, 4096, &n, 0))) return;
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
  static const BYTE before_signing_in = 2;
  BYTE b[CHUNK + 3];
  DWORD n, at;
  BOOL ok = TRUE;
  b[0] = (BYTE)(size + 1); b[1] = (BYTE)((size + 1) >> 8); b[2] = kind;
  memcpy(b + 3, body, size);
  EnterCriticalSection(&l->turn);
  /* Looked at here, because the connection may have changed hands while this one waited. */
  if (kind > before_signing_in && !l->secret) size = 0, ok = FALSE;
  for (at = 0; ok && at < size + 3; at += n) {
    OVERLAPPED o = { .hEvent = l->writing };
    ok = finish(l->pipe, &o, WriteFile(l->pipe, b + at, size + 3 - at, NULL, &o), patience, &n);
  }
  LeaveCriticalSection(&l->turn);
  if (!ok && size) CancelIoEx(l->pipe, NULL);
  return ok;
}

enum { FROM_GRANT = 1, FROM_AREA = 2, FROM_EVENT = 3, FROM_WANT = 4, FROM_NAME = 5, FROM_VOUCH = 6 };
enum { TO_HELLO = 1, TO_DECISION = 2, TO_SECURE = 3, TO_PICTURE = 4, TO_PIXELS = 5, TO_STOP = 6 };

static void serve(struct link *l) {
  BYTE head[2], b[8200], area[16] = { 0 }, name[200];
  char hello[KEY + SIGNATURE + 1];
  DWORD size, named = 0;
  if (!greeting(l, hello) || !say(l, TO_HELLO, hello, KEY + SIGNATURE)) return;
  l->vouched[0] = 0;
  while (hear(l, head, 2) && (size = u16(head)) && size < sizeof b && hear(l, b, size)) {
    if (b[0] == FROM_EVENT) event(l, b + 1, size - 1);
    else if (b[0] == FROM_AREA && size == 17) {
      memcpy(area, b + 1, 16);
      if (l->secret) tell(AREA, l, area, 16);
    } else if (b[0] == FROM_NAME && size - 1 <= sizeof name) {
      memcpy(name, b + 1, named = size - 1);
    } else if (b[0] == FROM_VOUCH) {
      b[size] = 0;
      vouch(l, (char *)b + 1);
    } else if (b[0] == FROM_WANT) {
      if (l->secret) tell(WANT, l, b, 0);
    } else if (b[0] == FROM_GRANT) {
      BYTE yes;
      while (GetTickCount64() < not_before) Sleep(200);
      yes = (BYTE)grant(l, (char *)b + 1, size - 1);
      if (yes) {
        tell(OPEN, l, name, named);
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
    if (l->pair) bcrypt.DestroyKey(l->pair);
    if (l->secret) bcrypt.DestroyKey(l->secret);
    l->pair = l->secret = NULL;
    DisconnectNamedPipe(l->pipe);
    LeaveCriticalSection(&l->turn);
  }
  return 0;
}

/* Brings what the hands say to the connection it is for. */
static DWORD WINAPI from_hands(void *pipe) {
  static BYTE b[CHUNK];
  BYTE head[6];
  DWORD size;
  while (read_all(pipe, head, 6) && (size = u32(head)) <= sizeof b && head[5] < LINKS && (!size || read_all(pipe, b, size))) {
    struct link *l = &links[head[5]];
    BYTE kind = head[4] == SECURE ? TO_SECURE : head[4] == PICTURE ? TO_PICTURE : head[4] == PIXELS ? TO_PIXELS : head[4] == STOP ? TO_STOP : 0;
    if (kind == TO_STOP) not_before = GetTickCount64() + PAUSE;
    if (kind) say(l, kind, b, size);
  }
  ExitProcess(NO_PARTNER);
}

int input_check(void) {
  WCHAR name[64], text[512];
  BYTE private_half[PRIVATE];
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, FALSE };
  DWORD session = 0, n;
  BYTE b;
  int k;
  own_paths();
  if (!read_list(&allowed)) return NO_LIST;
  if (!load_ciphers() || !read_all(GetStdHandle(STD_INPUT_HANDLE), private_half, PRIVATE) ||
      !good(bcrypt.ImportKeyPair(ecdsa, NULL, BCRYPT_ECCPRIVATE_BLOB, &identity, private_half, PRIVATE, 0))) return NO_CIPHERS;
  SecureZeroMemory(private_half, sizeof private_half);
  InitializeCriticalSection(&telling);
  hands = GetStdHandle(STD_OUTPUT_HANDLE);
  ProcessIdToSessionId(GetCurrentProcessId(), &session);
  swprintf(name, 64, L"\\\\.\\pipe\\LRemoteInput.%lu", session);
  /*
   * Whoever may write to a pipe may also add an instance of their own to it. So nobody else gets in until all of them
   * exist, and then there is no room for another. After that for this person's programs only, at the ordinary level; never
   * over the network.
   */
  swprintf(text, 512, L"D:P(A;;GA;;;OW)S:(ML;;NW;;;ME)");
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL)) return NO_PIPE;
  for (k = 0; k < LINKS; k++) {
    struct link *l = &links[k];
    InitializeCriticalSection(&l->turn);
    l->reading = CreateEventW(NULL, TRUE, FALSE, NULL);
    l->writing = CreateEventW(NULL, TRUE, FALSE, NULL);
    l->pipe = CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX | WRITE_DAC | FILE_FLAG_OVERLAPPED | (k ? 0 : FILE_FLAG_FIRST_PIPE_INSTANCE), PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, LINKS, 262144, 65536, 0, &sa);
    if (l->pipe == INVALID_HANDLE_VALUE) return NO_PIPE;
  }
  swprintf(text, 512, L"D:P(A;;GA;;;OW)(A;;GRGW;;;%hs)", allowed.owner);
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL) ||
      !SetKernelObjectSecurity(links[0].pipe, DACL_SECURITY_INFORMATION, sa.lpSecurityDescriptor)) return NO_PIPE;
  for (k = 0; k < LINKS; k++) CloseHandle(CreateThread(NULL, 0, wait_for_app, &links[k], 0, NULL));
  CloseHandle(CreateThread(NULL, 0, from_hands, GetStdHandle(STD_ERROR_HANDLE), 0, NULL));
  /* The service closes the other end when it stops. The hands notice that this process is gone, and let go. */
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &b, 1, &n, NULL) && n) ;
  return OK;
}
