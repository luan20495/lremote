/* What the service for administrator windows shares with the two programs it starts. */
#ifndef LREMOTE_INPUT_H
#define LREMOTE_INPUT_H
#include "common.h"

#define KEY 87            /* a P-256 public key: 65 bytes in base64url */
#define SIGNATURE 86      /* 64 bytes in base64url */
#define DEVICES 40
#define LINKS 4           /* connections from the app at one time */

/* Exit codes of the two programs, for setup.log. */
enum { NO_LIST = 31, NO_CIPHERS = 32, NO_PIPE = 33, NO_PARTNER = 34 };

struct allowed { char owner[200], host[KEY + 1], device[DEVICES][KEY + 1]; int count; };
BOOL read_list(struct allowed *a);
/* For the programs that run from the installed folder. */
void own_paths(void);

/*
 * Between the gatekeeper and the hands, over pipes that nobody else can open:
 * four bytes of length, one letter for the kind, the number of the connection, the rest.
 */
enum {
  /* To the hands. A connection counts from OPEN to GONE. */
  OPEN = 'o', GONE = 'g', PRESS = 'e', AREA = 'r', NAME_OF_VIEWER = 'n', WANT = 'w',
  /* Back. */
  SECURE = 's', PICTURE = 'f', PIXELS = 'd', STOP = 'x'
};
#define CHUNK 60000

BOOL read_all(HANDLE pipe, void *to, DWORD size);
BOOL pass(HANDLE pipe, BYTE kind, BYTE link, const void *body, DWORD size);
static inline UINT16 u16(const BYTE *b) { return (UINT16)(b[0] | b[1] << 8); }
static inline UINT32 u32(const BYTE *b) { return (UINT32)u16(b) | (UINT32)u16(b + 2) << 16; }

int input_check(void);
int input_press(void);
#endif
