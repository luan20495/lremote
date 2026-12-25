/* What the service for administrator windows shares with the two programs it starts. */
#ifndef LREMOTE_INPUT_H
#define LREMOTE_INPUT_H
#include "common.h"

#define KEY 87            /* a P-256 public key: 65 bytes in base64url */
#define SIGNATURE 86      /* 64 bytes in base64url */
#define DEVICES 40
#define LINKS 10          /* connections from the app at one time: one for each of its eight sessions, and two that are on their way out */

/* Exit codes of the two programs, for setup.log. */
enum { NO_LIST = 31, NO_CIPHERS = 32, NO_PIPE = 33, NO_PARTNER = 34 };

struct allowed { char owner[200], host[KEY + 1], device[DEVICES][KEY + 1]; int count; };
BOOL read_list(struct allowed *a);
/*
 * A key pair of the gatekeeper for one start. The service writes the public half into the installed folder and hands the
 * private half to the gatekeeper alone, so the app can tell the gatekeeper from another program that took its pipe.
 */
#define PRIVATE 104       /* as Windows exports it */
BOOL new_identity(BYTE private_half[PRIVATE], char public_half[KEY + 1]);
/* For the programs that run from the installed folder. */
void own_paths(void);

/*
 * Between the gatekeeper and the hands, over pipes that nobody else can open:
 * four bytes of length, one letter for the kind, the number of the connection, the rest.
 */
enum {
  /* To the hands. A connection counts from OPEN, which carries the name of the viewer, to GONE. */
  OPEN = 'o', GONE = 'g', PRESS = 'e', AREA = 'r', WANT = 'w',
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
