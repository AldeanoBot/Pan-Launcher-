#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <winhttp.h>
#include <shellapi.h>
#include <ctype.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "pan_json.h"
#include "pan_mc.h"

#define WM_TRAY_CALLBACK (WM_APP + 10)
#define WM_APP_SHUTDOWN  (WM_APP + 11)
#define WM_APP_REOPEN_UI (WM_APP + 12)
#define ID_TRAY_ICON     1
#define IDM_OPEN_UI      1001
#define IDM_EXIT_APP     1002

static HINSTANCE g_hInst = NULL;
static HWND g_trayHwnd = NULL;
static SOCKET g_listenSock = INVALID_SOCKET;
static volatile LONG g_shuttingDown = 0;
static uint16_t g_port = 41735;
static wchar_t g_panDir[MAX_PATH] = L"";
static wchar_t g_appRoot[MAX_PATH] = L"";
static wchar_t g_selfPath[MAX_PATH] = L"";

static CRITICAL_SECTION g_verCs;
static char* g_cachedVersionsJson = NULL;
static ULONGLONG g_cachedVersionsAt = 0;

/* =========================================================================
 * Utilities
 * ========================================================================= */

static int FileExistsW(const wchar_t* path) {
  DWORD attr = GetFileAttributesW(path);
  return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

static int FindEdgeOrChrome(wchar_t* outPath, size_t cap) {
  const wchar_t* candidates[5] = {
      L"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      L"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      L"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      L"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      NULL
  };
  for (int i = 0; candidates[i]; i++) {
    if (FileExistsW(candidates[i])) {
      wcsncpy(outPath, candidates[i], cap - 1);
      outPath[cap - 1] = L'\0';
      return 1;
    }
  }
  wchar_t localApp[MAX_PATH];
  DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH);
  if (n > 0 && n < MAX_PATH) {
    _snwprintf(outPath, cap, L"%ls\\Google\\Chrome\\Application\\chrome.exe", localApp);
    outPath[cap - 1] = L'\0';
    if (FileExistsW(outPath)) return 1;
  }
  return 0;
}

static void OpenLauncherUi(const wchar_t* panDir, uint16_t port) {
  wchar_t wv2Exe[MAX_PATH];
  _snwprintf(wv2Exe, MAX_PATH, L"%ls\\appbin\\Pan-Launcher-WV2.exe", panDir);
  wv2Exe[MAX_PATH - 1] = L'\0';

  if (FileExistsW(wv2Exe)) {
    wchar_t binDir[MAX_PATH];
    _snwprintf(binDir, MAX_PATH, L"%ls\\appbin", panDir);
    binDir[MAX_PATH - 1] = L'\0';
    wchar_t wvArgs[64];
    _snwprintf(wvArgs, 64, L"--port=%u", (unsigned)port);
    ShellExecuteW(NULL, L"open", wv2Exe, wvArgs, binDir, SW_SHOWNORMAL);
    return;
  }

  wchar_t browser[MAX_PATH];
  if (FindEdgeOrChrome(browser, MAX_PATH)) {
    wchar_t args[1024];
    _snwprintf(
        args,
        1024,
        L"--app=http://127.0.0.1:%u/ --user-data-dir=\"%ls\\appprofile\"",
        (unsigned)port,
        panDir);
    args[1023] = L'\0';
    ShellExecuteW(NULL, L"open", browser, args, panDir, SW_SHOWNORMAL);
    return;
  }

  wchar_t url[128];
  _snwprintf(url, 128, L"http://127.0.0.1:%u/", (unsigned)port);
  ShellExecuteW(NULL, L"open", url, NULL, NULL, SW_SHOWNORMAL);
}

static void EscapeJsonStr(const char* src, char* dst, size_t cap) {
  if (!dst || cap == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  size_t j = 0;
  for (size_t i = 0; src[i] && j + 4 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c == '"' || c == '\\') {
      dst[j++] = '\\';
      dst[j++] = (char)c;
    } else if (c == '\n') {
      dst[j++] = '\\';
      dst[j++] = 'n';
    } else if (c == '\r') {
      /* skip */
    } else if (c < 0x20) {
      dst[j++] = ' ';
    } else {
      dst[j++] = (char)c;
    }
  }
  dst[j] = '\0';
}

static int StrStartsWithCI(const char* s, const char* prefix) {
  size_t len = strlen(prefix);
  return _strnicmp(s, prefix, len) == 0;
}

static int StrEndsWithCI(const char* s, const char* suffix) {
  size_t slen = strlen(s);
  size_t xlen = strlen(suffix);
  if (slen < xlen) return 0;
  return _stricmp(s + (slen - xlen), suffix) == 0;
}

static int CheckNativeHostAlive(uint16_t port) {
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) return 0;

  u_long nonblock = 1;
  ioctlsocket(s, FIONBIO, &nonblock);

  struct sockaddr_in addr;
  ZeroMemory(&addr, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons(port);
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

  int rc = connect(s, (struct sockaddr*)&addr, sizeof(addr));
  if (rc == SOCKET_ERROR) {
    if (WSAGetLastError() != WSAEWOULDBLOCK) {
      closesocket(s);
      return 0;
    }
    fd_set wfds;
    FD_ZERO(&wfds);
    FD_SET(s, &wfds);
    struct timeval tv;
    tv.tv_sec = 0;
    tv.tv_usec = 350000;
    if (select(0, NULL, &wfds, NULL, &tv) <= 0) {
      closesocket(s);
      return 0;
    }
    int so_err = 0;
    int len = sizeof(so_err);
    getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&so_err, &len);
    if (so_err != 0) {
      closesocket(s);
      return 0;
    }
  }

  nonblock = 0;
  ioctlsocket(s, FIONBIO, &nonblock);
  DWORD rcvTimeout = 600;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&rcvTimeout, sizeof(rcvTimeout));

  const char* req =
      "GET /api/health HTTP/1.1\r\n"
      "Host: 127.0.0.1\r\n"
      "Connection: close\r\n\r\n";
  send(s, req, (int)strlen(req), 0);

  char buf[1024];
  int total = 0;
  while (total < (int)sizeof(buf) - 1) {
    int n = recv(s, buf + total, (int)sizeof(buf) - 1 - total, 0);
    if (n <= 0) break;
    total += n;
  }
  buf[total] = '\0';
  closesocket(s);

  return strstr(buf, "pan-launcher-native") != NULL;
}

/* =========================================================================
 * Socket Send / HTTP Helpers
 * ========================================================================= */

static int SendAll(SOCKET s, const char* data, size_t len) {
  size_t sent = 0;
  while (sent < len) {
    int chunk = (len - sent) > 65536 ? 65536 : (int)(len - sent);
    int n = send(s, data + sent, chunk, 0);
    if (n <= 0) return 0;
    sent += (size_t)n;
  }
  return 1;
}

static __declspec(thread) char t_corsOrigin[256] = "";

static int IsLoopbackOriginA(const char* origin) {
  if (!origin || !origin[0]) return 0;
  const char* p = NULL;
  if (_strnicmp(origin, "http://", 7) == 0) p = origin + 7;
  else if (_strnicmp(origin, "https://", 8) == 0) p = origin + 8;
  else return 0;

  if (_strnicmp(p, "localhost", 9) == 0 && (p[9] == '\0' || p[9] == ':')) return 1;
  if (strncmp(p, "127.0.0.1", 9) == 0 && (p[9] == '\0' || p[9] == ':')) return 1;
  if (strncmp(p, "[::1]", 5) == 0 && (p[5] == '\0' || p[5] == ':')) return 1;
  return 0;
}

static void SendHttpResponse(
    SOCKET s,
    int code,
    const char* statusText,
    const char* contentType,
    const void* body,
    size_t bodyLen,
    int noStore,
    const char* extraHeaders) {
  char corsLine[384] = "";
  if (t_corsOrigin[0] && IsLoopbackOriginA(t_corsOrigin)) {
    _snprintf(corsLine, sizeof(corsLine), "Access-Control-Allow-Origin: %s\r\nVary: Origin\r\n", t_corsOrigin);
    corsLine[sizeof(corsLine) - 1] = '\0';
  }
  char hdr[1792];
  int hlen = _snprintf(
      hdr,
      sizeof(hdr),
      "HTTP/1.1 %d %s\r\n"
      "Content-Type: %s\r\n"
      "Content-Length: %llu\r\n"
      "Connection: close\r\n"
      "X-Content-Type-Options: nosniff\r\n"
      "Referrer-Policy: no-referrer\r\n"
      "%s"
      "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
      "Access-Control-Allow-Headers: Content-Type\r\n"
      "%s%s\r\n",
      code,
      statusText,
      contentType,
      (unsigned long long)bodyLen,
      corsLine,
      noStore ? "Cache-Control: no-store, no-cache, must-revalidate\r\nPragma: no-cache\r\n" : "",
      extraHeaders ? extraHeaders : "");
  if (hlen > 0) {
    SendAll(s, hdr, (size_t)hlen);
  }
  if (body && bodyLen > 0) {
    SendAll(s, (const char*)body, bodyLen);
  }
}

static void SendJsonResponse(SOCKET s, int code, const char* jsonBody) {
  const char* st =
      (code == 200) ? "OK" :
      (code == 400) ? "Bad Request" :
      (code == 403) ? "Forbidden" :
      (code == 404) ? "Not Found" :
      (code == 413) ? "Payload Too Large" : "Internal Server Error";
  SendHttpResponse(s, code, st, "application/json; charset=utf-8", jsonBody, strlen(jsonBody), 1, NULL);
}

/* =========================================================================
 * Minecraft Server List Ping (SLP) + VarInt
 * ========================================================================= */

static size_t WriteVarInt(uint8_t* dst, uint32_t v) {
  size_t i = 0;
  do {
    uint8_t b = (uint8_t)(v & 0x7Fu);
    v >>= 7;
    if (v != 0) b |= 0x80u;
    dst[i++] = b;
  } while (v != 0);
  return i;
}

static int ReadVarInt(const uint8_t* src, size_t avail, size_t* pos, uint32_t* out) {
  uint32_t result = 0;
  int shift = 0;
  for (int i = 0; i < 5; i++) {
    if (*pos >= avail) return 0;
    uint8_t b = src[(*pos)++];
    result |= (uint32_t)(b & 0x7Fu) << shift;
    if ((b & 0x80u) == 0) {
      *out = result;
      return 1;
    }
    shift += 7;
  }
  return -1;
}

static void StripMotdCodes(const char* src, char* dst, size_t cap) {
  size_t j = 0;
  int prevWs = 1;
  for (size_t i = 0; src && src[i] && j + 1 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c == 0xC2 && (unsigned char)src[i + 1] == 0xA7 && src[i + 2]) {
      i += 2;
      continue;
    }
    if (c == 0xA7 && src[i + 1]) {
      i += 1;
      continue;
    }
    if (c == '\r' || c == '\n' || c == '\t' || c == ' ') {
      if (!prevWs) {
        dst[j++] = ' ';
        prevWs = 1;
      }
    } else if (c >= 0x20) {
      dst[j++] = (char)c;
      prevWs = 0;
    }
  }
  while (j > 0 && dst[j - 1] == ' ') j--;
  dst[j] = '\0';
}

static void ExtractMotdText(const PanJsonValue* desc, char* out, size_t cap) {
  if (!desc || cap == 0) return;
  if (desc->type == PAN_JSON_STRING && desc->u.str) {
    strncat(out, desc->u.str, cap - strlen(out) - 1);
  } else if (desc->type == PAN_JSON_OBJECT) {
    const char* txt = pan_json_str(pan_json_get(desc, "text"), NULL);
    if (txt) strncat(out, txt, cap - strlen(out) - 1);
    const PanJsonValue* extra = pan_json_get(desc, "extra");
    if (extra && extra->type == PAN_JSON_ARRAY) {
      for (size_t i = 0; i < extra->u.arr.count; i++) {
        ExtractMotdText(extra->u.arr.items[i], out, cap);
      }
    }
  }
}

static int IsSafeHostnameA(const char* h) {
  if (!h || !h[0] || strlen(h) > 253) return 0;
  for (size_t i = 0; h[i]; i++) {
    unsigned char c = (unsigned char)h[i];
    if (!(isalnum(c) || c == '.' || c == '-' || c == '_')) return 0;
  }
  return 1;
}

static int IsBlockedIpv4Num(uint32_t ip) {
  uint8_t b0 = (uint8_t)(ip >> 24);
  uint8_t b1 = (uint8_t)((ip >> 16) & 0xFF);
  uint8_t b2 = (uint8_t)((ip >> 8) & 0xFF);
  if (b0 == 0 || b0 == 10 || b0 == 127) return 1;
  if (b0 == 100 && b1 >= 64 && b1 <= 127) return 1;
  if (b0 == 169 && b1 == 254) return 1;
  if (b0 == 172 && b1 >= 16 && b1 <= 31) return 1;
  if (b0 == 192 && b1 == 0 && b2 == 0) return 1;
  if (b0 == 192 && b1 == 0 && b2 == 2) return 1;
  if (b0 == 192 && b1 == 168) return 1;
  if (b0 == 198 && (b1 == 18 || b1 == 19)) return 1;
  if (b0 == 198 && b1 == 51 && b2 == 100) return 1;
  if (b0 == 203 && b1 == 0 && b2 == 113) return 1;
  if (b0 >= 224) return 1;
  return 0;
}

static int IsBlockedSockaddr(const struct sockaddr* sa) {
  if (!sa) return 1;
  if (sa->sa_family == AF_INET) {
    const struct sockaddr_in* sin = (const struct sockaddr_in*)sa;
    return IsBlockedIpv4Num(ntohl(sin->sin_addr.s_addr));
  }
  if (sa->sa_family == AF_INET6) {
    const struct sockaddr_in6* sin6 = (const struct sockaddr_in6*)sa;
    const uint8_t* b = sin6->sin6_addr.s6_addr;
    int allZero = 1;
    for (int i = 0; i < 15; i++) {
      if (b[i] != 0) { allZero = 0; break; }
    }
    if (allZero && (b[15] == 0 || b[15] == 1)) return 1; /* :: / ::1 */
    if ((b[0] & 0xFE) == 0xFC) return 1; /* fc00::/7 */
    if (b[0] == 0xFE && (b[1] & 0xC0) == 0x80) return 1; /* fe80::/10 */
    if (b[0] == 0xFF) return 1; /* ff00::/8 */
    /* ::ffff:0:0/96 IPv4-mapped */
    int v4mapped = 1;
    for (int i = 0; i < 10; i++) if (b[i] != 0) { v4mapped = 0; break; }
    if (v4mapped && b[10] == 0xFF && b[11] == 0xFF) {
      uint32_t v4 = ((uint32_t)b[12] << 24) | ((uint32_t)b[13] << 16) | ((uint32_t)b[14] << 8) | (uint32_t)b[15];
      return IsBlockedIpv4Num(v4);
    }
    return 0;
  }
  return 1;
}

static void HandleMcPing(SOCKET clientSock, const char* reqBody, size_t reqLen) {
  PanJsonValue* body = pan_json_parse(reqBody, reqLen);
  const char* rawAddr = body ? pan_json_str(pan_json_get(body, "address"), "") : "";

  char trimmed[256];
  size_t ti = 0;
  while (*rawAddr == ' ' || *rawAddr == '\t') rawAddr++;
  for (size_t i = 0; rawAddr[i] && ti + 1 < sizeof(trimmed); i++) {
    if (rawAddr[i] == ' ' || rawAddr[i] == '\t' || rawAddr[i] == '\r' || rawAddr[i] == '\n') break;
    trimmed[ti++] = rawAddr[i];
  }
  trimmed[ti] = '\0';
  pan_json_free(body);

  if (trimmed[0] == '\0') {
    SendJsonResponse(clientSock, 400, "{\"error\":\"Direcci\\u00f3n de servidor requerida\"}");
    return;
  }

  char host[256];
  uint16_t port = 25565;
  const char* colon = strchr(trimmed, ':');
  if (colon) {
    if (strchr(colon + 1, ':') != NULL) {
      SendJsonResponse(clientSock, 400, "{\"online\":false,\"error\":\"Formato de direcci\\u00f3n inv\\u00e1lido\"}");
      return;
    }
    size_t hlen = (size_t)(colon - trimmed);
    if (hlen >= sizeof(host)) hlen = sizeof(host) - 1;
    memcpy(host, trimmed, hlen);
    host[hlen] = '\0';
    const char* pstr = colon + 1;
    if (!pstr[0]) {
      SendJsonResponse(clientSock, 400, "{\"online\":false,\"error\":\"Puerto inv\\u00e1lido\"}");
      return;
    }
    for (size_t k = 0; pstr[k]; k++) {
      if (!isdigit((unsigned char)pstr[k])) {
        SendJsonResponse(clientSock, 400, "{\"online\":false,\"error\":\"Puerto inv\\u00e1lido\"}");
        return;
      }
    }
    long p = strtol(pstr, NULL, 10);
    if (p < 1 || p > 65535) {
      SendJsonResponse(clientSock, 400, "{\"online\":false,\"error\":\"Puerto fuera de rango\"}");
      return;
    }
    port = (uint16_t)p;
  } else {
    strncpy(host, trimmed, sizeof(host) - 1);
    host[sizeof(host) - 1] = '\0';
  }

  if (!IsSafeHostnameA(host)) {
    SendJsonResponse(clientSock, 400, "{\"online\":false,\"error\":\"Host inv\\u00e1lido\"}");
    return;
  }

  char escHost[512];
  EscapeJsonStr(host, escHost, sizeof(escHost));

  char portStr[16];
  _snprintf(portStr, sizeof(portStr), "%u", (unsigned)port);

  struct addrinfo hints;
  ZeroMemory(&hints, sizeof(hints));
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;

  struct addrinfo* res = NULL;
  if (getaddrinfo(host, portStr, &hints, &res) != 0 || !res) {
    char out[1024];
    _snprintf(
        out,
        sizeof(out),
        "{\"online\":false,\"host\":\"%s\",\"port\":%u,\"latencyMs\":null,"
        "\"playersOnline\":null,\"playersMax\":null,\"versionName\":null,"
        "\"motd\":null,\"error\":\"No se pudo resolver el dominio\"}",
        escHost,
        (unsigned)port);
    SendJsonResponse(clientSock, 200, out);
    return;
  }

  for (struct addrinfo* cur = res; cur; cur = cur->ai_next) {
    if (IsBlockedSockaddr(cur->ai_addr)) {
      freeaddrinfo(res);
      char out[1024];
      _snprintf(
          out,
          sizeof(out),
          "{\"online\":false,\"host\":\"%s\",\"port\":%u,\"latencyMs\":null,"
          "\"playersOnline\":null,\"playersMax\":null,\"versionName\":null,"
          "\"motd\":null,\"error\":\"Direcci\\u00f3n privada o reservada bloqueada\"}",
          escHost,
          (unsigned)port);
      SendJsonResponse(clientSock, 403, out);
      return;
    }
  }

  SOCKET mc = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
  if (mc == INVALID_SOCKET) {
    freeaddrinfo(res);
    char out[1024];
    _snprintf(
        out,
        sizeof(out),
        "{\"online\":false,\"host\":\"%s\",\"port\":%u,\"latencyMs\":null,"
        "\"playersOnline\":null,\"playersMax\":null,\"versionName\":null,"
        "\"motd\":null,\"error\":\"Error creando socket\"}",
        escHost,
        (unsigned)port);
    SendJsonResponse(clientSock, 200, out);
    return;
  }

  ULONGLONG tStart = GetTickCount64();
  u_long nonblock = 1;
  ioctlsocket(mc, FIONBIO, &nonblock);
  int cRc = connect(mc, res->ai_addr, (int)res->ai_addrlen);
  freeaddrinfo(res);

  int connected = (cRc == 0);
  if (!connected && WSAGetLastError() == WSAEWOULDBLOCK) {
    fd_set wfds;
    FD_ZERO(&wfds);
    FD_SET(mc, &wfds);
    struct timeval tv;
    tv.tv_sec = 2;
    tv.tv_usec = 200000;
    if (select(0, NULL, &wfds, NULL, &tv) > 0) {
      int soErr = 0;
      int soLen = sizeof(soErr);
      getsockopt(mc, SOL_SOCKET, SO_ERROR, (char*)&soErr, &soLen);
      connected = (soErr == 0);
    }
  }

  if (!connected) {
    closesocket(mc);
    char out[1024];
    _snprintf(
        out,
        sizeof(out),
        "{\"online\":false,\"host\":\"%s\",\"port\":%u,\"latencyMs\":null,"
        "\"playersOnline\":null,\"playersMax\":null,\"versionName\":null,"
        "\"motd\":null,\"error\":\"Sin respuesta (tiempo agotado)\"}",
        escHost,
        (unsigned)port);
    SendJsonResponse(clientSock, 200, out);
    return;
  }

  nonblock = 0;
  ioctlsocket(mc, FIONBIO, &nonblock);
  DWORD rcvTimeout = 2000;
  setsockopt(mc, SOL_SOCKET, SO_RCVTIMEO, (const char*)&rcvTimeout, sizeof(rcvTimeout));

  /* Build Handshake + Status Request */
  uint8_t pkt[700];
  uint8_t hsPayload[600];
  size_t hp = 0;
  hp += WriteVarInt(hsPayload + hp, 767);
  size_t hlen = strlen(host);
  if (hlen > 250) hlen = 250;
  hp += WriteVarInt(hsPayload + hp, (uint32_t)hlen);
  memcpy(hsPayload + hp, host, hlen);
  hp += hlen;
  hsPayload[hp++] = (uint8_t)((port >> 8) & 0xFF);
  hsPayload[hp++] = (uint8_t)(port & 0xFF);
  hp += WriteVarInt(hsPayload + hp, 1); /* Status */

  uint8_t idBuf[5];
  size_t idLen = WriteVarInt(idBuf, 0x00);
  size_t totalHs = idLen + hp;
  size_t ppos = 0;
  ppos += WriteVarInt(pkt + ppos, (uint32_t)totalHs);
  memcpy(pkt + ppos, idBuf, idLen);
  ppos += idLen;
  memcpy(pkt + ppos, hsPayload, hp);
  ppos += hp;

  /* Status Request packet: len=1, id=0x00 */
  pkt[ppos++] = 0x01;
  pkt[ppos++] = 0x00;

  SendAll(mc, (const char*)pkt, ppos);

  uint8_t* recvBuf = (uint8_t*)malloc(65536);
  size_t recvLen = 0;
  int gotSlp = 0;
  long playersOnline = -1;
  long playersMax = -1;
  char verName[128] = "";
  char motdClean[512] = "";

  if (recvBuf) {
    while (recvLen < 65536) {
      int n = recv(mc, (char*)(recvBuf + recvLen), (int)(65536 - recvLen), 0);
      if (n <= 0) break;
      recvLen += (size_t)n;

      size_t cursor = 0;
      uint32_t pktLen = 0;
      if (ReadVarInt(recvBuf, recvLen, &cursor, &pktLen) == 1 && recvLen >= cursor + pktLen) {
        uint32_t pktId = 0;
        uint32_t jsonLen = 0;
        if (ReadVarInt(recvBuf, recvLen, &cursor, &pktId) == 1 && pktId == 0x00 &&
            ReadVarInt(recvBuf, recvLen, &cursor, &jsonLen) == 1 && cursor + jsonLen <= recvLen) {
          PanJsonValue* pj = pan_json_parse((const char*)(recvBuf + cursor), jsonLen);
          if (pj) {
            const PanJsonValue* players = pan_json_get(pj, "players");
            if (players) {
              const PanJsonValue* po = pan_json_get(players, "online");
              const PanJsonValue* pm = pan_json_get(players, "max");
              if (po && po->type == PAN_JSON_NUMBER) playersOnline = (long)po->u.number;
              if (pm && pm->type == PAN_JSON_NUMBER) playersMax = (long)pm->u.number;
            }
            const PanJsonValue* ver = pan_json_get(pj, "version");
            if (ver) {
              const char* vn = pan_json_str(pan_json_get(ver, "name"), NULL);
              if (vn) {
                strncpy(verName, vn, sizeof(verName) - 1);
                verName[sizeof(verName) - 1] = '\0';
              }
            }
            char rawMotd[512] = "";
            ExtractMotdText(pan_json_get(pj, "description"), rawMotd, sizeof(rawMotd));
            StripMotdCodes(rawMotd, motdClean, sizeof(motdClean));
            pan_json_free(pj);
            gotSlp = 1;
          }
        }
        break;
      }
    }
    free(recvBuf);
  }

  ULONGLONG elapsed = GetTickCount64() - tStart;
  if (elapsed < 1) elapsed = 1;
  closesocket(mc);

  if (!motdClean[0]) {
    strcpy(motdClean, gotSlp ? "Servidor Minecraft" : "Servidor accesible por TCP");
  }

  char escVer[256], escMotd[1024];
  EscapeJsonStr(verName, escVer, sizeof(escVer));
  EscapeJsonStr(motdClean, escMotd, sizeof(escMotd));

  char poBuf[32], pmBuf[32], verJson[300];
  if (playersOnline >= 0) _snprintf(poBuf, sizeof(poBuf), "%ld", playersOnline);
  else strcpy(poBuf, "null");
  if (playersMax >= 0) _snprintf(pmBuf, sizeof(pmBuf), "%ld", playersMax);
  else strcpy(pmBuf, "null");
  if (verName[0]) _snprintf(verJson, sizeof(verJson), "\"%s\"", escVer);
  else strcpy(verJson, "null");

  char out[2048];
  _snprintf(
      out,
      sizeof(out),
      "{\"online\":true,\"host\":\"%s\",\"port\":%u,\"latencyMs\":%llu,"
      "\"playersOnline\":%s,\"playersMax\":%s,\"versionName\":%s,\"motd\":\"%s\"}",
      escHost,
      (unsigned)port,
      (unsigned long long)elapsed,
      poBuf,
      pmBuf,
      verJson,
      escMotd);
  SendJsonResponse(clientSock, 200, out);
}

/* =========================================================================
 * Live Mojang Versions Query (with fast cached fallback)
 * ========================================================================= */

static void HandleMcVersionsImpl(SOCKET clientSock, int panFormat) {
  static const char* FALLBACK_VERSIONS =
      "{\"latest\":{\"release\":\"26.3\",\"snapshot\":\"26w14a\"},"
      "\"versions\":["
      "{\"id\":\"26.3\",\"type\":\"release\"},"
      "{\"id\":\"26.2\",\"type\":\"release\"},"
      "{\"id\":\"1.21.11\",\"type\":\"release\"},"
      "{\"id\":\"1.21.4\",\"type\":\"release\"},"
      "{\"id\":\"1.21.3\",\"type\":\"release\"},"
      "{\"id\":\"1.21.1\",\"type\":\"release\"},"
      "{\"id\":\"1.20.4\",\"type\":\"release\"},"
      "{\"id\":\"1.20.1\",\"type\":\"release\"},"
      "{\"id\":\"1.19.4\",\"type\":\"release\"},"
      "{\"id\":\"1.18.2\",\"type\":\"release\"},"
      "{\"id\":\"1.16.5\",\"type\":\"release\"},"
      "{\"id\":\"1.12.2\",\"type\":\"release\"},"
      "{\"id\":\"1.8.9\",\"type\":\"release\"}"
      "]}";

  static const char* FALLBACK_PAN_VERSIONS =
      "{\"stale\":true,\"source\":\"cache\",\"items\":["
      "{\"id\":\"26.3\",\"order\":0,\"type\":\"release\",\"category\":\"release\",\"released\":\"2026-04-01T12:00:00Z\",\"latestRelease\":true},"
      "{\"id\":\"26.2\",\"order\":1,\"type\":\"release\",\"category\":\"release\",\"released\":\"2026-03-10T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.21.11\",\"order\":2,\"type\":\"release\",\"category\":\"release\",\"released\":\"2025-12-09T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.21.4\",\"order\":3,\"type\":\"release\",\"category\":\"release\",\"released\":\"2024-12-03T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.21.3\",\"order\":4,\"type\":\"release\",\"category\":\"release\",\"released\":\"2024-10-23T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.21.1\",\"order\":5,\"type\":\"release\",\"category\":\"release\",\"released\":\"2024-08-08T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.20.4\",\"order\":6,\"type\":\"release\",\"category\":\"release\",\"released\":\"2023-12-07T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.20.1\",\"order\":7,\"type\":\"release\",\"category\":\"release\",\"released\":\"2023-06-12T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.19.4\",\"order\":8,\"type\":\"release\",\"category\":\"release\",\"released\":\"2023-03-14T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.16.5\",\"order\":9,\"type\":\"release\",\"category\":\"release\",\"released\":\"2021-01-15T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.12.2\",\"order\":10,\"type\":\"release\",\"category\":\"release\",\"released\":\"2017-09-18T12:00:00Z\",\"latestRelease\":false},"
      "{\"id\":\"1.8.9\",\"order\":11,\"type\":\"release\",\"category\":\"release\",\"released\":\"2015-12-09T12:00:00Z\",\"latestRelease\":false}"
      "]}";

  if (!panFormat) {
    EnterCriticalSection(&g_verCs);
    if (g_cachedVersionsJson && (GetTickCount64() - g_cachedVersionsAt) < 300000ULL) {
      char* copy = _strdup(g_cachedVersionsJson);
      LeaveCriticalSection(&g_verCs);
      if (copy) {
        SendJsonResponse(clientSock, 200, copy);
        free(copy);
        return;
      }
    }
    LeaveCriticalSection(&g_verCs);
  }

  /* Quick WinHTTP query to Mojang Piston Meta */
  char* builtJson = NULL;
  HINTERNET hSession = WinHttpOpen(L"PanLauncher/2.4 (Windows)", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (hSession) {
    WinHttpSetTimeouts(hSession, 2000, 2000, 2000, 3500);
    HINTERNET hConn = WinHttpConnect(hSession, L"piston-meta.mojang.com", INTERNET_DEFAULT_HTTPS_PORT, 0);
    if (hConn) {
      HINTERNET hReq = WinHttpOpenRequest(hConn, L"GET", L"/mc/game/version_manifest_v2.json", NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
      if (hReq) {
        if (WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
            WinHttpReceiveResponse(hReq, NULL)) {
          DWORD status = 0, stSz = sizeof(status);
          WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, NULL, &status, &stSz, NULL);
          if (status == 200) {
            size_t cap = 65536, len = 0;
            char* buf = (char*)malloc(cap);
            if (buf) {
              for (;;) {
                DWORD avail = 0;
                if (!WinHttpQueryDataAvailable(hReq, &avail) || avail == 0) break;
                if (len + avail + 1 > cap) {
                  if (cap >= 2097152) break;
                  size_t ncap = cap * 2;
                  while (ncap < len + avail + 1) ncap *= 2;
                  char* nb = (char*)realloc(buf, ncap);
                  if (!nb) break;
                  buf = nb;
                  cap = ncap;
                }
                DWORD rd = 0;
                if (!WinHttpReadData(hReq, buf + len, avail, &rd) || rd == 0) break;
                len += rd;
              }
              buf[len] = '\0';

              PanJsonValue* root = pan_json_parse(buf, len);
              if (root) {
                const PanJsonValue* latest = pan_json_get(root, "latest");
                const char* lrel = pan_json_str(pan_json_get(latest, "release"), "26.3");
                const char* lsnp = pan_json_str(pan_json_get(latest, "snapshot"), "26w14a");
                const PanJsonValue* vers = pan_json_get(root, "versions");

                if (panFormat && vers && vers->type == PAN_JSON_ARRAY) {
                  size_t outCap = 524288;
                  builtJson = (char*)malloc(outCap);
                  if (builtJson) {
                    size_t pos = (size_t)_snprintf(builtJson, outCap, "{\"stale\":false,\"source\":\"official\",\"items\":[");
                    int added = 0;
                    for (size_t i = 0; i < vers->u.arr.count && added < 1200 && pos + 320 < outCap; i++) {
                      const PanJsonValue* item = vers->u.arr.items[i];
                      const char* vtype = pan_json_str(pan_json_get(item, "type"), "release");
                      const char* vid = pan_json_str(pan_json_get(item, "id"), "");
                      const char* rtime = pan_json_str(pan_json_get(item, "releaseTime"), "");
                      const char* sha1 = pan_json_str(pan_json_get(item, "sha1"), "");
                      if (!vid[0]) continue;
                      char eId[64], eType[32], eRt[64], eSha[64];
                      EscapeJsonStr(vid, eId, sizeof(eId));
                      EscapeJsonStr(vtype, eType, sizeof(eType));
                      EscapeJsonStr(rtime, eRt, sizeof(eRt));
                      EscapeJsonStr(sha1, eSha, sizeof(eSha));
                      int isLatestRel = (strcmp(vid, lrel) == 0);
                      int isLatestSnap = (strcmp(vid, lsnp) == 0);
                      int wn = _snprintf(
                          builtJson + pos, outCap - pos,
                          "%s{\"id\":\"%s\",\"order\":%d,\"type\":\"%s\",\"category\":\"%s\",\"rawType\":\"%s\",\"released\":\"%s\",\"sha1\":\"%s\",\"source\":\"official\",\"latestRelease\":%s,\"latestSnapshot\":%s}",
                          added > 0 ? "," : "", eId, added, eType, eType, eType, eRt, eSha,
                          isLatestRel ? "true" : "false", isLatestSnap ? "true" : "false");
                      if (wn > 0) pos += (size_t)wn;
                      added++;
                    }
                    if (pos + 4 < outCap) {
                      builtJson[pos++] = ']';
                      builtJson[pos++] = '}';
                      builtJson[pos] = '\0';
                    }
                  }
                } else if (!panFormat && vers && vers->type == PAN_JSON_ARRAY) {
                  builtJson = (char*)malloc(32768);
                  if (builtJson) {
                    char eRel[64], eSnp[64];
                    EscapeJsonStr(lrel, eRel, sizeof(eRel));
                    EscapeJsonStr(lsnp, eSnp, sizeof(eSnp));
                    size_t pos = (size_t)_snprintf(
                        builtJson, 32768,
                        "{\"latest\":{\"release\":\"%s\",\"snapshot\":\"%s\"},\"versions\":[",
                        eRel, eSnp);
                    int added = 0;
                    for (size_t i = 0; i < vers->u.arr.count && added < 120 && pos + 128 < 32768; i++) {
                      const PanJsonValue* item = vers->u.arr.items[i];
                      const char* vtype = pan_json_str(pan_json_get(item, "type"), "");
                      const char* vid = pan_json_str(pan_json_get(item, "id"), "");
                      if (strcmp(vtype, "release") == 0 && vid[0]) {
                        char eId[64];
                        EscapeJsonStr(vid, eId, sizeof(eId));
                        int wn = _snprintf(builtJson + pos, 32768 - pos, "%s{\"id\":\"%s\",\"type\":\"release\"}", added > 0 ? "," : "", eId);
                        if (wn > 0) pos += (size_t)wn;
                        added++;
                      }
                    }
                    if (pos + 4 < 32768) {
                      builtJson[pos++] = ']';
                      builtJson[pos++] = '}';
                      builtJson[pos] = '\0';
                    }
                  }
                }
                pan_json_free(root);
              }
              free(buf);
            }
          }
        }
        WinHttpCloseHandle(hReq);
      }
      WinHttpCloseHandle(hConn);
    }
    WinHttpCloseHandle(hSession);
  }

  if (builtJson) {
    if (!panFormat) {
      EnterCriticalSection(&g_verCs);
      free(g_cachedVersionsJson);
      g_cachedVersionsJson = _strdup(builtJson);
      g_cachedVersionsAt = GetTickCount64();
      LeaveCriticalSection(&g_verCs);
    }
    SendJsonResponse(clientSock, 200, builtJson);
    free(builtJson);
    return;
  }

  SendJsonResponse(clientSock, 200, panFormat ? FALLBACK_PAN_VERSIONS : FALLBACK_VERSIONS);
}

static void HandleMcVersions(SOCKET clientSock) {
  HandleMcVersionsImpl(clientSock, 0);
}

static void HandlePanVersions(SOCKET clientSock) {
  HandleMcVersionsImpl(clientSock, 1);
}

static void HandleLoaderCatalog(SOCKET clientSock, const char* tail) {
  char loader[32] = "";
  char mcVer[96] = "1.21.4";
  const char* slash = tail ? strchr(tail, '/') : NULL;
  if (tail && slash) {
    size_t llen = (size_t)(slash - tail);
    if (llen >= sizeof(loader)) llen = sizeof(loader) - 1;
    memcpy(loader, tail, llen);
    loader[llen] = '\0';
    const char* gv = slash + 1;
    size_t j = 0;
    for (size_t i = 0; gv[i] && gv[i] != '/' && j + 1 < sizeof(mcVer); i++) {
      if (gv[i] == '%' && isxdigit((unsigned char)gv[i + 1]) && isxdigit((unsigned char)gv[i + 2])) {
        char hx[3] = {gv[i + 1], gv[i + 2], '\0'};
        mcVer[j++] = (char)strtol(hx, NULL, 16);
        i += 2;
      } else {
        mcVer[j++] = gv[i];
      }
    }
    mcVer[j] = '\0';
  } else if (tail && tail[0]) {
    strncpy(loader, tail, sizeof(loader) - 1);
  }

  if (_stricmp(loader, "vanilla") == 0) {
    HandlePanVersions(clientSock);
    return;
  }
  char* outBuf = (char*)malloc(32768);
  if (!outBuf) {
    SendJsonResponse(clientSock, 500, "{\"error\":\"Sin memoria\"}");
    return;
  }
  pan_mc_loader_catalog_json(loader, mcVer, outBuf, 32768);
  SendJsonResponse(clientSock, 200, outBuf);
  free(outBuf);
}

/* =========================================================================
 * Static File Serving
 * ========================================================================= */

static const char* GetMimeType(const wchar_t* path) {
  const wchar_t* dot = wcsrchr(path, L'.');
  if (!dot) return "application/octet-stream";
  if (_wcsicmp(dot, L".html") == 0) return "text/html; charset=utf-8";
  if (_wcsicmp(dot, L".js") == 0 || _wcsicmp(dot, L".mjs") == 0) return "application/javascript; charset=utf-8";
  if (_wcsicmp(dot, L".css") == 0) return "text/css; charset=utf-8";
  if (_wcsicmp(dot, L".json") == 0) return "application/json; charset=utf-8";
  if (_wcsicmp(dot, L".webmanifest") == 0) return "application/manifest+json; charset=utf-8";
  if (_wcsicmp(dot, L".svg") == 0) return "image/svg+xml";
  if (_wcsicmp(dot, L".png") == 0) return "image/png";
  if (_wcsicmp(dot, L".jpg") == 0 || _wcsicmp(dot, L".jpeg") == 0) return "image/jpeg";
  if (_wcsicmp(dot, L".ico") == 0) return "image/x-icon";
  if (_wcsicmp(dot, L".woff") == 0) return "font/woff";
  if (_wcsicmp(dot, L".woff2") == 0) return "font/woff2";
  if (_wcsicmp(dot, L".txt") == 0) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

static void ServeFileW(SOCKET clientSock, const wchar_t* fullPath, const char* mimeType, int noStore, const char* extraHeaders) {
  HANDLE hFile = CreateFileW(fullPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) {
    SendJsonResponse(clientSock, 404, "{\"error\":\"Archivo no encontrado\"}");
    return;
  }
  LARGE_INTEGER fs;
  if (!GetFileSizeEx(hFile, &fs) || fs.QuadPart < 0 || fs.QuadPart > 64LL * 1024LL * 1024LL) {
    CloseHandle(hFile);
    SendJsonResponse(clientSock, 500, "{\"error\":\"Error leyendo archivo\"}");
    return;
  }
  size_t sz = (size_t)fs.QuadPart;
  uint8_t* buf = (uint8_t*)malloc(sz > 0 ? sz : 1);
  if (!buf) {
    CloseHandle(hFile);
    SendJsonResponse(clientSock, 500, "{\"error\":\"Sin memoria\"}");
    return;
  }
  size_t done = 0;
  int ok = 1;
  while (done < sz) {
    DWORD chunk = (sz - done) > 65536 ? 65536 : (DWORD)(sz - done);
    DWORD rd = 0;
    if (!ReadFile(hFile, buf + done, chunk, &rd, NULL) || rd == 0) {
      ok = 0;
      break;
    }
    done += rd;
  }
  CloseHandle(hFile);
  if (!ok) {
    free(buf);
    SendJsonResponse(clientSock, 500, "{\"error\":\"Lectura incompleta\"}");
    return;
  }
  SendHttpResponse(clientSock, 200, "OK", mimeType, buf, sz, noStore, extraHeaders);
  free(buf);
}

static int UrlDecodePathStrict(const char* src, char* out, size_t cap) {
  if (!src || !out || cap == 0) return 0;
  size_t j = 0;
  for (size_t i = 0; src[i] && j + 1 < cap; i++) {
    char ch = src[i];
    if (ch == '%' && isxdigit((unsigned char)src[i + 1]) && isxdigit((unsigned char)src[i + 2])) {
      char hx[3] = {src[i + 1], src[i + 2], '\0'};
      unsigned int code = (unsigned int)strtoul(hx, NULL, 16);
      if (code == 0 || code < 0x20) return 0;
      ch = (char)code;
      i += 2;
    }
    out[j++] = ch;
  }
  out[j] = '\0';
  return 1;
}

static void ServeStaticRoute(SOCKET clientSock, const char* relPath) {
  char decoded[512];
  if (!UrlDecodePathStrict(relPath ? relPath : "", decoded, sizeof(decoded))) {
    SendJsonResponse(clientSock, 403, "{\"error\":\"Ruta no permitida\"}");
    return;
  }

  /* Reject traversal or Windows drive prefixes */
  if (strstr(decoded, "..") != NULL || strchr(decoded, ':') != NULL || decoded[0] == '/' || decoded[0] == '\\') {
    SendJsonResponse(clientSock, 403, "{\"error\":\"Ruta no permitida\"}");
    return;
  }

  wchar_t wRel[512];
  if (decoded[0] == '\0') {
    wcscpy(wRel, L"index.html");
  } else {
    if (MultiByteToWideChar(CP_UTF8, 0, decoded, -1, wRel, 512) <= 0) {
      wcscpy(wRel, L"index.html");
    }
    for (int i = 0; wRel[i]; i++) {
      if (wRel[i] == L'/') wRel[i] = L'\\';
    }
  }

  wchar_t rawFull[MAX_PATH], canonBase[MAX_PATH], fullPath[MAX_PATH];
  _snwprintf(rawFull, MAX_PATH, L"%ls\\%ls", g_appRoot, wRel);
  rawFull[MAX_PATH - 1] = L'\0';
  DWORD bl = GetFullPathNameW(g_appRoot, MAX_PATH, canonBase, NULL);
  DWORD fl = GetFullPathNameW(rawFull, MAX_PATH, fullPath, NULL);
  if (bl == 0 || bl >= MAX_PATH || fl == 0 || fl >= MAX_PATH ||
      _wcsnicmp(fullPath, canonBase, bl) != 0 ||
      (fullPath[bl] != L'\\' && fullPath[bl] != L'\0')) {
    SendJsonResponse(clientSock, 403, "{\"error\":\"Ruta no permitida\"}");
    return;
  }

  int exists = FileExistsW(fullPath);
  if (!exists) {
    _snwprintf(fullPath, MAX_PATH, L"%ls\\index.html", g_appRoot);
    fullPath[MAX_PATH - 1] = L'\0';
  }

  const char* mime = GetMimeType(fullPath);
  int noStore = StrEndsWithCI(decoded, ".html") || StrEndsWithCI(decoded, ".js") ||
                StrEndsWithCI(decoded, ".css") || StrEndsWithCI(decoded, ".json") ||
                decoded[0] == '\0' || !exists;
  ServeFileW(clientSock, fullPath, mime, noStore, NULL);
}

static void SanitizeExtNameA(const char* in, const char* ext, const char* fallback, char* out, size_t cap) {
  if (!out || cap == 0) return;
  out[0] = '\0';
  if (!in) in = "";
  const char* lastSlash = strrchr(in, '/');
  const char* lastBack = strrchr(in, '\\');
  const char* base = lastSlash > lastBack ? lastSlash + 1 : (lastBack ? lastBack + 1 : in);
  size_t j = 0;
  size_t extLen = strlen(ext);
  for (size_t i = 0; base[i] && j + extLen + 2 < cap; i++) {
    unsigned char c = (unsigned char)base[i];
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
        c == '.' || c == '_' || c == '-' || c == '+') {
      if (j == 0 && c == '.') continue;
      out[j++] = (char)c;
    } else {
      out[j++] = '_';
    }
  }
  out[j] = '\0';
  if (j == 0) {
    strncpy(out, fallback, cap - 1);
    out[cap - 1] = '\0';
    return;
  }
  if (!StrEndsWithCI(out, ext) && j + extLen < cap) {
    strcat(out, ext);
  }
}

static void SanitizeJarNameA(const char* in, char* out, size_t cap) {
  SanitizeExtNameA(in, ".jar", "custom-mod.jar", out, cap);
}

static void SanitizeZipNameA(const char* in, char* out, size_t cap) {
  SanitizeExtNameA(in, ".zip", "pack.zip", out, cap);
}

static void ExtractQueryParamDecoded(const char* query, const char* key, char* out, size_t cap) {
  if (!out || cap == 0) return;
  out[0] = '\0';
  if (!query || !key) return;
  size_t klen = strlen(key);
  const char* p = query;
  while (*p) {
    const char* amp = strchr(p, '&');
    size_t segLen = amp ? (size_t)(amp - p) : strlen(p);
    if (segLen > klen + 1 && _strnicmp(p, key, klen) == 0 && p[klen] == '=') {
      const char* val = p + klen + 1;
      size_t vlen = segLen - (klen + 1);
      size_t j = 0;
      for (size_t i = 0; i < vlen && j + 1 < cap; i++) {
        if (val[i] == '%' && i + 2 < vlen && isxdigit((unsigned char)val[i + 1]) && isxdigit((unsigned char)val[i + 2])) {
          char hx[3] = {val[i + 1], val[i + 2], '\0'};
          out[j++] = (char)strtol(hx, NULL, 16);
          i += 2;
        } else if (val[i] == '+') {
          out[j++] = ' ';
        } else {
          out[j++] = val[i];
        }
      }
      out[j] = '\0';
      return;
    }
    if (!amp) break;
    p = amp + 1;
  }
}

static void GetCustomModsDirW(wchar_t* outDir, size_t cap) {
  _snwprintf(outDir, cap, L"%ls\\custom-mods", g_panDir);
  outDir[cap - 1] = L'\0';
  CreateDirectoryW(g_panDir, NULL);
  CreateDirectoryW(outDir, NULL);
}

static void GetSharedResourcePacksDirW(wchar_t* outDir, size_t cap) {
  wchar_t sharedRoot[MAX_PATH];
  _snwprintf(sharedRoot, MAX_PATH, L"%ls\\shared", g_panDir);
  sharedRoot[MAX_PATH - 1] = L'\0';
  _snwprintf(outDir, cap, L"%ls\\shared\\resourcepacks", g_panDir);
  outDir[cap - 1] = L'\0';
  CreateDirectoryW(g_panDir, NULL);
  CreateDirectoryW(sharedRoot, NULL);
  CreateDirectoryW(outDir, NULL);
}

static void HandleCustomModsList(SOCKET clientSock) {
  wchar_t modsDir[MAX_PATH];
  GetCustomModsDirW(modsDir, MAX_PATH);

  char dirUtf8[MAX_PATH * 3] = "";
  WideCharToMultiByte(CP_UTF8, 0, modsDir, -1, dirUtf8, sizeof(dirUtf8), NULL, NULL);
  char escDir[MAX_PATH * 3] = "";
  EscapeJsonStr(dirUtf8, escDir, sizeof(escDir));

  size_t outCap = 131072;
  char* out = (char*)malloc(outCap);
  if (!out) {
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    return;
  }
  size_t pos = (size_t)_snprintf(out, outCap, "{\"ok\":true,\"dir\":\"%s\",\"files\":[", escDir);

  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*.jar", modsDir);
  pattern[MAX_PATH - 1] = L'\0';

  WIN32_FIND_DATAW fd;
  HANDLE hFind = FindFirstFileW(pattern, &fd);
  int count = 0;
  if (hFind != INVALID_HANDLE_VALUE) {
    do {
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
      char fnUtf8[512] = "";
      WideCharToMultiByte(CP_UTF8, 0, fd.cFileName, -1, fnUtf8, sizeof(fnUtf8), NULL, NULL);
      char escFn[768] = "";
      EscapeJsonStr(fnUtf8, escFn, sizeof(escFn));
      ULONGLONG fsize = (((ULONGLONG)fd.nFileSizeHigh) << 32) | fd.nFileSizeLow;
      if (pos + strlen(escFn) + 96 >= outCap) break;
      pos += (size_t)_snprintf(out + pos, outCap - pos, "%s{\"filename\":\"%s\",\"size\":%llu}",
                               count > 0 ? "," : "", escFn, (unsigned long long)fsize);
      count++;
    } while (FindNextFileW(hFind, &fd));
    FindClose(hFind);
  }
  _snprintf(out + pos, outCap - pos, "]}");
  SendJsonResponse(clientSock, 200, out);
  free(out);
}

static void HandleCustomModsFile(SOCKET clientSock, const char* query) {
  char rawName[256] = "";
  char safeName[256] = "";
  ExtractQueryParamDecoded(query, "filename", rawName, sizeof(rawName));
  if (!rawName[0]) {
    SendJsonResponse(clientSock, 400, "{\"ok\":false,\"error\":\"Nombre requerido\"}");
    return;
  }
  SanitizeJarNameA(rawName, safeName, sizeof(safeName));
  wchar_t modsDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
  GetCustomModsDirW(modsDir, MAX_PATH);
  MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
  _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", modsDir, wName);
  fullPath[MAX_PATH - 1] = L'\0';
  ServeFileW(clientSock, fullPath, "application/java-archive", 1, NULL);
}

static void HandleCustomModsUpload(SOCKET clientSock, const char* query, const char* body, size_t bodyLen) {
  if (!body || bodyLen < 4 || (unsigned char)body[0] != 0x50 || (unsigned char)body[1] != 0x4B) {
    SendJsonResponse(clientSock, 400, "{\"ok\":false,\"error\":\"Archivo .jar/.zip no v\\u00e1lido\"}");
    return;
  }
  char rawName[256] = "";
  char safeName[256] = "";
  ExtractQueryParamDecoded(query, "filename", rawName, sizeof(rawName));
  SanitizeJarNameA(rawName[0] ? rawName : "custom-mod.jar", safeName, sizeof(safeName));

  wchar_t modsDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
  GetCustomModsDirW(modsDir, MAX_PATH);
  MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
  _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", modsDir, wName);
  fullPath[MAX_PATH - 1] = L'\0';

  HANDLE hFile = CreateFileW(fullPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) {
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"No se pudo guardar el archivo .jar\"}");
    return;
  }
  size_t written = 0;
  int ok = 1;
  while (written < bodyLen) {
    DWORD chunk = (bodyLen - written) > 65536 ? 65536 : (DWORD)(bodyLen - written);
    DWORD wr = 0;
    if (!WriteFile(hFile, body + written, chunk, &wr, NULL) || wr == 0) {
      ok = 0;
      break;
    }
    written += wr;
  }
  CloseHandle(hFile);
  if (!ok) {
    DeleteFileW(fullPath);
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"Escritura incompleta del .jar\"}");
    return;
  }
  char escFn[512] = "";
  EscapeJsonStr(safeName, escFn, sizeof(escFn));
  char resp[700];
  _snprintf(resp, sizeof(resp), "{\"ok\":true,\"filename\":\"%s\",\"size\":%llu}", escFn, (unsigned long long)bodyLen);
  SendJsonResponse(clientSock, 200, resp);
}

static void HandleCustomModsDelete(SOCKET clientSock, const char* body, size_t bodyLen) {
  PanJsonValue* req = body && bodyLen > 0 ? pan_json_parse(body, bodyLen) : NULL;
  const char* fn = req ? pan_json_str(pan_json_get(req, "filename"), "") : "";
  if (fn && fn[0]) {
    char safeName[256] = "";
    SanitizeJarNameA(fn, safeName, sizeof(safeName));
    wchar_t modsDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
    GetCustomModsDirW(modsDir, MAX_PATH);
    MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
    _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", modsDir, wName);
    fullPath[MAX_PATH - 1] = L'\0';
    DeleteFileW(fullPath);
  }
  pan_json_free(req);
  SendJsonResponse(clientSock, 200, "{\"ok\":true}");
}

static void HandleCustomModsOpenFolder(SOCKET clientSock) {
  wchar_t modsDir[MAX_PATH];
  GetCustomModsDirW(modsDir, MAX_PATH);
  ShellExecuteW(NULL, L"open", modsDir, NULL, NULL, SW_SHOWNORMAL);
  SendJsonResponse(clientSock, 200, "{\"ok\":true}");
}

static void HandleResourcePacksList(SOCKET clientSock) {
  wchar_t rpDir[MAX_PATH];
  GetSharedResourcePacksDirW(rpDir, MAX_PATH);

  char dirUtf8[MAX_PATH * 3] = "";
  WideCharToMultiByte(CP_UTF8, 0, rpDir, -1, dirUtf8, sizeof(dirUtf8), NULL, NULL);
  char escDir[MAX_PATH * 3] = "";
  EscapeJsonStr(dirUtf8, escDir, sizeof(escDir));

  size_t outCap = 131072;
  char* out = (char*)malloc(outCap);
  if (!out) {
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    return;
  }
  size_t pos = (size_t)_snprintf(out, outCap, "{\"ok\":true,\"dir\":\"%s\",\"files\":[", escDir);

  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*.zip", rpDir);
  pattern[MAX_PATH - 1] = L'\0';

  WIN32_FIND_DATAW fd;
  HANDLE hFind = FindFirstFileW(pattern, &fd);
  int count = 0;
  if (hFind != INVALID_HANDLE_VALUE) {
    do {
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
      char fnUtf8[512] = "";
      WideCharToMultiByte(CP_UTF8, 0, fd.cFileName, -1, fnUtf8, sizeof(fnUtf8), NULL, NULL);
      char escFn[768] = "";
      EscapeJsonStr(fnUtf8, escFn, sizeof(escFn));
      ULONGLONG fsize = (((ULONGLONG)fd.nFileSizeHigh) << 32) | fd.nFileSizeLow;
      if (pos + strlen(escFn) + 96 >= outCap) break;
      pos += (size_t)_snprintf(out + pos, outCap - pos, "%s{\"filename\":\"%s\",\"size\":%llu}",
                               count > 0 ? "," : "", escFn, (unsigned long long)fsize);
      count++;
    } while (FindNextFileW(hFind, &fd));
    FindClose(hFind);
  }
  _snprintf(out + pos, outCap - pos, "]}");
  SendJsonResponse(clientSock, 200, out);
  free(out);
}

static void HandleResourcePacksFile(SOCKET clientSock, const char* query) {
  char rawName[256] = "";
  char safeName[256] = "";
  ExtractQueryParamDecoded(query, "filename", rawName, sizeof(rawName));
  if (!rawName[0]) {
    SendJsonResponse(clientSock, 400, "{\"ok\":false,\"error\":\"Nombre requerido\"}");
    return;
  }
  SanitizeZipNameA(rawName, safeName, sizeof(safeName));
  wchar_t rpDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
  GetSharedResourcePacksDirW(rpDir, MAX_PATH);
  MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
  _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", rpDir, wName);
  fullPath[MAX_PATH - 1] = L'\0';
  ServeFileW(clientSock, fullPath, "application/zip", 1, NULL);
}

static void HandleResourcePacksUpload(SOCKET clientSock, const char* query, const char* body, size_t bodyLen) {
  if (!body || bodyLen < 4 || (unsigned char)body[0] != 0x50 || (unsigned char)body[1] != 0x4B) {
    SendJsonResponse(clientSock, 400, "{\"ok\":false,\"error\":\"Archivo .zip no v\\u00e1lido\"}");
    return;
  }
  char rawName[256] = "";
  char safeName[256] = "";
  ExtractQueryParamDecoded(query, "filename", rawName, sizeof(rawName));
  SanitizeZipNameA(rawName[0] ? rawName : "pack.zip", safeName, sizeof(safeName));

  wchar_t rpDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
  GetSharedResourcePacksDirW(rpDir, MAX_PATH);
  MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
  _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", rpDir, wName);
  fullPath[MAX_PATH - 1] = L'\0';

  HANDLE hFile = CreateFileW(fullPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) {
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"No se pudo guardar el resource pack\"}");
    return;
  }
  size_t written = 0;
  int ok = 1;
  while (written < bodyLen) {
    DWORD chunk = (bodyLen - written) > 65536 ? 65536 : (DWORD)(bodyLen - written);
    DWORD wr = 0;
    if (!WriteFile(hFile, body + written, chunk, &wr, NULL) || wr == 0) {
      ok = 0;
      break;
    }
    written += wr;
  }
  CloseHandle(hFile);
  if (!ok) {
    DeleteFileW(fullPath);
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"Escritura incompleta del resource pack\"}");
    return;
  }
  char escFn[512] = "";
  EscapeJsonStr(safeName, escFn, sizeof(escFn));
  char resp[700];
  _snprintf(resp, sizeof(resp), "{\"ok\":true,\"filename\":\"%s\",\"size\":%llu}", escFn, (unsigned long long)bodyLen);
  SendJsonResponse(clientSock, 200, resp);
}

static void HandleResourcePacksDelete(SOCKET clientSock, const char* body, size_t bodyLen) {
  PanJsonValue* req = body && bodyLen > 0 ? pan_json_parse(body, bodyLen) : NULL;
  const char* fn = req ? pan_json_str(pan_json_get(req, "filename"), "") : "";
  if (fn && fn[0]) {
    char safeName[256] = "";
    SanitizeZipNameA(fn, safeName, sizeof(safeName));
    wchar_t rpDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
    GetSharedResourcePacksDirW(rpDir, MAX_PATH);
    MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
    _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", rpDir, wName);
    fullPath[MAX_PATH - 1] = L'\0';
    DeleteFileW(fullPath);
  }
  pan_json_free(req);
  SendJsonResponse(clientSock, 200, "{\"ok\":true}");
}

static void HandleResourcePacksOpenFolder(SOCKET clientSock) {
  wchar_t rpDir[MAX_PATH];
  GetSharedResourcePacksDirW(rpDir, MAX_PATH);
  ShellExecuteW(NULL, L"open", rpDir, NULL, NULL, SW_SHOWNORMAL);
  SendJsonResponse(clientSock, 200, "{\"ok\":true}");
}

static void SanitizeBedrockPackNameA(const char* raw, char* out, size_t cap) {
  if (!out || cap == 0) return;
  const char* base = raw ? strrchr(raw, '/') : NULL;
  const char* base2 = raw ? strrchr(raw, '\\') : NULL;
  if (base2 && (!base || base2 > base)) base = base2;
  const char* src = base ? (base + 1) : (raw ? raw : "");
  size_t j = 0;
  for (size_t i = 0; src[i] && j + 16 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (isalnum(c) || c == '.' || c == '-' || c == '_' || c == ' ') {
      out[j++] = (char)c;
    } else {
      out[j++] = '_';
    }
  }
  out[j] = '\0';
  if (!out[0]) strcpy(out, "pack.mcpack");
  const char* dot = strrchr(out, '.');
  if (!dot || (_stricmp(dot, ".mcpack") != 0 && _stricmp(dot, ".mcaddon") != 0 &&
               _stricmp(dot, ".mcworld") != 0 && _stricmp(dot, ".mctemplate") != 0)) {
    strncat(out, ".mcpack", cap - strlen(out) - 1);
  }
}

static void HandleBedrockImportPack(SOCKET clientSock, const char* query, const char* body, size_t bodyLen) {
  if (!body || bodyLen < 4 || (unsigned char)body[0] != 0x50 || (unsigned char)body[1] != 0x4B) {
    SendJsonResponse(clientSock, 400, "{\"ok\":false,\"error\":\"Archivo .mcpack/.mcaddon/.mcworld no v\\u00e1lido\"}");
    return;
  }
  char rawName[256] = "";
  char safeName[256] = "";
  ExtractQueryParamDecoded(query, "filename", rawName, sizeof(rawName));
  SanitizeBedrockPackNameA(rawName[0] ? rawName : "pack.mcpack", safeName, sizeof(safeName));

  wchar_t packsDir[MAX_PATH], wName[256], fullPath[MAX_PATH];
  _snwprintf(packsDir, MAX_PATH, L"%ls\\bedrock-packs", g_panDir);
  packsDir[MAX_PATH - 1] = L'\0';
  CreateDirectoryW(g_panDir, NULL);
  CreateDirectoryW(packsDir, NULL);
  MultiByteToWideChar(CP_UTF8, 0, safeName, -1, wName, 256);
  _snwprintf(fullPath, MAX_PATH, L"%ls\\%ls", packsDir, wName);
  fullPath[MAX_PATH - 1] = L'\0';

  HANDLE hFile = CreateFileW(fullPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) {
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"No se pudo guardar el pack Bedrock\"}");
    return;
  }
  size_t written = 0;
  int ok = 1;
  while (written < bodyLen) {
    DWORD chunk = (bodyLen - written) > 65536 ? 65536 : (DWORD)(bodyLen - written);
    DWORD wr = 0;
    if (!WriteFile(hFile, body + written, chunk, &wr, NULL) || wr == 0) {
      ok = 0;
      break;
    }
    written += wr;
  }
  CloseHandle(hFile);
  if (!ok) {
    DeleteFileW(fullPath);
    SendJsonResponse(clientSock, 500, "{\"ok\":false,\"error\":\"Escritura incompleta del pack Bedrock\"}");
    return;
  }

  ShellExecuteW(NULL, L"open", fullPath, NULL, NULL, SW_SHOWNORMAL);
  char escFn[512] = "";
  EscapeJsonStr(safeName, escFn, sizeof(escFn));
  char resp[700];
  _snprintf(resp, sizeof(resp), "{\"ok\":true,\"opened\":true,\"filename\":\"%s\",\"size\":%llu}",
            escFn, (unsigned long long)bodyLen);
  SendJsonResponse(clientSock, 200, resp);
}

static void HandleBedrockOpenFolder(SOCKET clientSock) {
  wchar_t localApp[MAX_PATH] = L"";
  wchar_t targetDir[MAX_PATH] = L"";
  if (GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH) > 0) {
    _snwprintf(targetDir, MAX_PATH,
               L"%ls\\Packages\\Microsoft.MinecraftUWP_8wekyb3d8bbwe\\LocalState\\games\\com.mojang",
               localApp);
    targetDir[MAX_PATH - 1] = L'\0';
  }
  DWORD attr = targetDir[0] ? GetFileAttributesW(targetDir) : INVALID_FILE_ATTRIBUTES;
  if (attr == INVALID_FILE_ATTRIBUTES || !(attr & FILE_ATTRIBUTE_DIRECTORY)) {
    _snwprintf(targetDir, MAX_PATH, L"%ls\\bedrock-packs", g_panDir);
    targetDir[MAX_PATH - 1] = L'\0';
    CreateDirectoryW(g_panDir, NULL);
    CreateDirectoryW(targetDir, NULL);
  }
  ShellExecuteW(NULL, L"open", targetDir, NULL, NULL, SW_SHOWNORMAL);
  SendJsonResponse(clientSock, 200, "{\"ok\":true}");
}

/* =========================================================================
 * Multi-Threaded HTTP Request Worker
 * ========================================================================= */

static DWORD WINAPI HttpClientThread(LPVOID param) {
  SOCKET s = (SOCKET)(uintptr_t)param;

  DWORD ioTimeout = 8000;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&ioTimeout, sizeof(ioTimeout));
  setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char*)&ioTimeout, sizeof(ioTimeout));

  size_t cap = 16384;
  size_t len = 0;
  char* buf = (char*)malloc(cap);
  if (!buf) {
    closesocket(s);
    return 0;
  }

  char* hdrEnd = NULL;
  while (len < 65536) {
    if (len + 4096 + 1 > cap) {
      size_t ncap = cap * 2;
      char* nb = (char*)realloc(buf, ncap);
      if (!nb) break;
      buf = nb;
      cap = ncap;
    }
    int n = recv(s, buf + len, 4096, 0);
    if (n <= 0) break;
    len += (size_t)n;
    buf[len] = '\0';
    hdrEnd = strstr(buf, "\r\n\r\n");
    if (hdrEnd) break;
  }

  if (!hdrEnd) {
    free(buf);
    closesocket(s);
    return 0;
  }

  t_corsOrigin[0] = '\0';
  size_t hdrLen = (size_t)(hdrEnd - buf) + 4;
  size_t contentLength = 0;
  int clInvalid = 0;
  int clTooBig = 0;

  /* Parse Content-Length and Origin case-insensitively */
  for (const char* p = buf; p < hdrEnd; ) {
    const char* lineEnd = strstr(p, "\r\n");
    if (!lineEnd || lineEnd > hdrEnd) break;
    if ((size_t)(lineEnd - p) > 15 && StrStartsWithCI(p, "Content-Length:")) {
      const char* val = p + 15;
      while (val < lineEnd && (*val == ' ' || *val == '\t')) val++;
      if (val >= lineEnd) {
        clInvalid = 1;
      } else {
        uint64_t parsed = 0;
        for (const char* q = val; q < lineEnd && *q != ' ' && *q != '\t'; q++) {
          if (!isdigit((unsigned char)*q)) {
            clInvalid = 1;
            break;
          }
          parsed = parsed * 10ULL + (uint64_t)(*q - '0');
          if (parsed > 64ULL * 1024ULL * 1024ULL) {
            clTooBig = 1;
            break;
          }
        }
        if (!clInvalid && !clTooBig) contentLength = (size_t)parsed;
      }
    } else if ((size_t)(lineEnd - p) > 7 && StrStartsWithCI(p, "Origin:")) {
      const char* val = p + 7;
      while (val < lineEnd && (*val == ' ' || *val == '\t')) val++;
      size_t olen = (size_t)(lineEnd - val);
      while (olen > 0 && (val[olen - 1] == ' ' || val[olen - 1] == '\t')) olen--;
      if (olen >= sizeof(t_corsOrigin)) olen = sizeof(t_corsOrigin) - 1;
      memcpy(t_corsOrigin, val, olen);
      t_corsOrigin[olen] = '\0';
    }
    p = lineEnd + 2;
  }

  if (t_corsOrigin[0] && !IsLoopbackOriginA(t_corsOrigin)) {
    SendJsonResponse(s, 403, "{\"ok\":false,\"error\":\"Origen no permitido\"}");
    free(buf);
    shutdown(s, SD_BOTH);
    closesocket(s);
    return 0;
  }
  if (clTooBig) {
    SendJsonResponse(s, 413, "{\"ok\":false,\"error\":\"Cuerpo demasiado grande\"}");
    free(buf);
    shutdown(s, SD_BOTH);
    closesocket(s);
    return 0;
  }
  if (clInvalid) {
    SendJsonResponse(s, 400, "{\"ok\":false,\"error\":\"Content-Length inv\\u00e1lido\"}");
    free(buf);
    shutdown(s, SD_BOTH);
    closesocket(s);
    return 0;
  }

  if (contentLength > 65536) {
    DWORD bigTimeout = 30000;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&bigTimeout, sizeof(bigTimeout));
  }

  /* Read remaining body bytes if any */
  size_t neededTotal = hdrLen + contentLength;
  if (neededTotal > cap - 1) {
    char* nb = (char*)realloc(buf, neededTotal + 1);
    if (!nb) {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
      free(buf);
      shutdown(s, SD_BOTH);
      closesocket(s);
      return 0;
    }
    buf = nb;
    cap = neededTotal + 1;
    hdrEnd = buf + hdrLen - 4;
  }
  while (len < neededTotal) {
    size_t want = neededTotal - len;
    int chunk = want > 65536 ? 65536 : (int)want;
    int n = recv(s, buf + len, chunk, 0);
    if (n <= 0) break;
    len += (size_t)n;
  }
  buf[len] = '\0';

  /* Parse request line: METHOD /path HTTP/1.x */
  char method[16] = "";
  char urlPath[1024] = "/";
  const char* sp1 = strchr(buf, ' ');
  if (sp1 && (size_t)(sp1 - buf) < sizeof(method)) {
    memcpy(method, buf, (size_t)(sp1 - buf));
    method[sp1 - buf] = '\0';
    const char* pStart = sp1 + 1;
    const char* sp2 = strpbrk(pStart, " \r\n");
    if (sp2) {
      size_t ulen = (size_t)(sp2 - pStart);
      if (ulen >= sizeof(urlPath)) ulen = sizeof(urlPath) - 1;
      memcpy(urlPath, pStart, ulen);
      urlPath[ulen] = '\0';
    }
  }

  char queryStr[1024] = "";
  char* qmark = strchr(urlPath, '?');
  if (qmark) {
    strncpy(queryStr, qmark + 1, sizeof(queryStr) - 1);
    queryStr[sizeof(queryStr) - 1] = '\0';
    *qmark = '\0';
  }
  const char* rel = urlPath[0] == '/' ? urlPath + 1 : urlPath;

  const char* bodyPtr = buf + hdrLen;
  size_t bodyLen = (len >= hdrLen) ? (len - hdrLen) : 0;
  if (bodyLen > contentLength) bodyLen = contentLength;

  if (_stricmp(method, "OPTIONS") == 0) {
    SendHttpResponse(s, 204, "No Content", "text/plain", "", 0, 1, NULL);
  } else if (strcmp(rel, "sw.js") == 0 || strcmp(rel, "registerSW.js") == 0) {
    static const char* SW_KILLER =
        "self.addEventListener('install',function(){self.skipWaiting();});\n"
        "self.addEventListener('activate',function(e){\n"
        "  e.waitUntil(self.registration.unregister().then(function(){\n"
        "    return self.clients.matchAll();\n"
        "  }).then(function(cs){\n"
        "    cs.forEach(function(c){try{c.navigate(c.url);}catch(err){}});\n"
        "  }));\n"
        "});\n";
    SendHttpResponse(s, 200, "OK", "application/javascript; charset=utf-8", SW_KILLER, strlen(SW_KILLER), 1, NULL);
  } else if (strcmp(rel, "api/local/minimize-ui") == 0 && _stricmp(method, "POST") == 0) {
    HWND cur = GetTopWindow(NULL);
    int minHits = 0;
    while (cur) {
      if (IsWindowVisible(cur) && cur != g_trayHwnd) {
        wchar_t title[256] = L"";
        if (GetWindowTextW(cur, title, 256) > 0 && wcsstr(title, L"Pan-Launcher") != NULL) {
          ShowWindowAsync(cur, SW_MINIMIZE);
          minHits++;
        }
      }
      cur = GetWindow(cur, GW_HWNDNEXT);
    }
    SendJsonResponse(s, 200, minHits > 0 ? "{\"ok\":true,\"minimized\":true}" : "{\"ok\":true,\"minimized\":false}");
  } else if (strcmp(rel, "api/local/apply-options") == 0 && _stricmp(method, "POST") == 0) {
    char errBuf[512] = "";
    if (pan_mc_apply_options_now(bodyPtr, bodyLen, errBuf, sizeof(errBuf))) {
      SendJsonResponse(s, 200, "{\"ok\":true}");
    } else {
      char escErr[1024];
      EscapeJsonStr(errBuf[0] ? errBuf : "No se pudieron aplicar ajustes", escErr, sizeof(escErr));
      char resp[1200];
      _snprintf(resp, sizeof(resp), "{\"ok\":false,\"error\":\"%s\"}", escErr);
      SendJsonResponse(s, 500, resp);
    }
  } else if (strcmp(rel, "api/health") == 0) {
    SendJsonResponse(s, 200, "{\"ok\":true,\"service\":\"pan-launcher-native\",\"canLaunchJava\":true,\"resourcePacks\":true,\"bedrock\":true,\"msAuth\":true}");
  } else if (strcmp(rel, "api/local/auth/microsoft/device-code") == 0 && _stricmp(method, "POST") == 0) {
    char* mRes = (char*)malloc(8192);
    if (mRes) {
      int ok = pan_mc_ms_device_code(bodyPtr, bodyLen, mRes, 8192);
      SendJsonResponse(s, ok ? 200 : 400, mRes);
      free(mRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/auth/microsoft/poll") == 0 && _stricmp(method, "POST") == 0) {
    char* mRes = (char*)malloc(16384);
    if (mRes) {
      int code = pan_mc_ms_poll(bodyPtr, bodyLen, mRes, 16384);
      SendJsonResponse(s, code == 200 ? 200 : 400, mRes);
      free(mRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"status\":\"error\",\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/auth/microsoft/refresh") == 0 && _stricmp(method, "POST") == 0) {
    char* mRes = (char*)malloc(16384);
    if (mRes) {
      int ok = pan_mc_ms_refresh(bodyPtr, bodyLen, mRes, 16384);
      SendJsonResponse(s, ok ? 200 : 401, mRes);
      free(mRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/bedrock") == 0 && _stricmp(method, "GET") == 0) {
    char* bBuf = (char*)malloc(8192);
    if (bBuf) {
      pan_mc_bedrock_status_json(bBuf, 8192);
      SendJsonResponse(s, 200, bBuf);
      free(bBuf);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/bedrock/launch") == 0 && _stricmp(method, "POST") == 0) {
    char* bRes = (char*)malloc(8192);
    if (bRes) {
      pan_mc_bedrock_launch(bodyPtr, bodyLen, bRes, 8192);
      SendJsonResponse(s, 200, bRes);
      free(bRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/bedrock/install") == 0 && _stricmp(method, "POST") == 0) {
    char* bRes = (char*)malloc(4096);
    if (bRes) {
      int ok = pan_mc_bedrock_install_start(bRes, 4096);
      SendJsonResponse(s, ok ? 200 : 500, bRes);
      free(bRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/bedrock/install/status") == 0 && _stricmp(method, "GET") == 0) {
    char* bRes = (char*)malloc(8192);
    if (bRes) {
      pan_mc_bedrock_install_status_json(bRes, 8192);
      SendJsonResponse(s, 200, bRes);
      free(bRes);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/bedrock/import-pack") == 0 && _stricmp(method, "POST") == 0) {
    HandleBedrockImportPack(s, queryStr, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/bedrock/open-folder") == 0 && _stricmp(method, "POST") == 0) {
    HandleBedrockOpenFolder(s);
  } else if (strcmp(rel, "api/mc/versions") == 0) {
    HandleMcVersions(s);
  } else if (strcmp(rel, "api/pan/versions") == 0) {
    HandlePanVersions(s);
  } else if (strncmp(rel, "api/pan/loaders/", 16) == 0) {
    HandleLoaderCatalog(s, rel + 16);
  } else if (strncmp(rel, "api/pan/catalog/", 16) == 0) {
    HandleLoaderCatalog(s, rel + 16);
  } else if (strcmp(rel, "api/mc/ping") == 0 && _stricmp(method, "POST") == 0) {
    HandleMcPing(s, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/mods") == 0 && _stricmp(method, "GET") == 0) {
    HandleCustomModsList(s);
  } else if (strcmp(rel, "api/local/mods/file") == 0 && _stricmp(method, "GET") == 0) {
    HandleCustomModsFile(s, queryStr);
  } else if (strcmp(rel, "api/local/mods/upload") == 0 && _stricmp(method, "POST") == 0) {
    HandleCustomModsUpload(s, queryStr, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/mods/delete") == 0 && _stricmp(method, "POST") == 0) {
    HandleCustomModsDelete(s, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/mods/open-folder") == 0 && _stricmp(method, "POST") == 0) {
    HandleCustomModsOpenFolder(s);
  } else if (strcmp(rel, "api/local/resourcepacks") == 0 && _stricmp(method, "GET") == 0) {
    HandleResourcePacksList(s);
  } else if (strcmp(rel, "api/local/resourcepacks/file") == 0 && _stricmp(method, "GET") == 0) {
    HandleResourcePacksFile(s, queryStr);
  } else if (strcmp(rel, "api/local/resourcepacks/upload") == 0 && _stricmp(method, "POST") == 0) {
    HandleResourcePacksUpload(s, queryStr, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/resourcepacks/delete") == 0 && _stricmp(method, "POST") == 0) {
    HandleResourcePacksDelete(s, bodyPtr, bodyLen);
  } else if (strcmp(rel, "api/local/resourcepacks/open-folder") == 0 && _stricmp(method, "POST") == 0) {
    HandleResourcePacksOpenFolder(s);
  } else if (strcmp(rel, "api/local/launch") == 0 && _stricmp(method, "POST") == 0) {
    if (bodyLen == 0) {
      SendJsonResponse(s, 400, "{\"ok\":false,\"error\":\"Falta configuraci\\u00f3n de lanzamiento\"}");
    } else {
      char errBuf[1024] = "";
      int rc = pan_mc_start_launch(bodyPtr, bodyLen, errBuf, sizeof(errBuf));
      if (rc != 0) {
        SendJsonResponse(s, 200, "{\"ok\":true,\"started\":true}");
      } else {
        char escErr[2048];
        EscapeJsonStr(errBuf[0] ? errBuf : "No se pudo iniciar Minecraft Java", escErr, sizeof(escErr));
        char resp[2200];
        _snprintf(resp, sizeof(resp), "{\"ok\":false,\"error\":\"%s\"}", escErr);
        SendJsonResponse(s, 500, resp);
      }
    }
  } else if (strcmp(rel, "api/local/stop") == 0 && _stricmp(method, "POST") == 0) {
    pan_mc_stop();
    SendJsonResponse(s, 200, "{\"ok\":true}");
  } else if (strcmp(rel, "api/local/java") == 0 && _stricmp(method, "GET") == 0) {
    char mcVer[64] = "";
    ExtractQueryParamDecoded(queryStr, "mcVersion", mcVer, sizeof(mcVer));
    char* javaBuf = (char*)malloc(32768);
    if (javaBuf) {
      pan_mc_list_java_json(mcVer, javaBuf, 32768);
      SendJsonResponse(s, 200, javaBuf);
      free(javaBuf);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/java/install") == 0 && _stricmp(method, "POST") == 0) {
    DWORD javaTimeout = 120000;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&javaTimeout, sizeof(javaTimeout));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char*)&javaTimeout, sizeof(javaTimeout));
    int reqMajor = 21;
    if (bodyPtr && bodyLen > 0) {
      PanJsonValue* jreq = pan_json_parse(bodyPtr, bodyLen);
      if (jreq && jreq->type == PAN_JSON_OBJECT) {
        int mj = (int)pan_json_num(pan_json_get(jreq, "major"), 0);
        if (mj > 0) {
          reqMajor = mj;
        } else {
          const char* mv = pan_json_str(pan_json_get(jreq, "mcVersion"), "");
          if (mv[0]) {
            if (isdigit((unsigned char)mv[0]) && isdigit((unsigned char)mv[1]) && atoi(mv) >= 26) reqMajor = 25;
            else if (strncmp(mv, "1.", 2) == 0) {
              int minor = atoi(mv + 2);
              if (minor >= 21 || (minor == 20 && strchr(mv + 2, '.') && atoi(strchr(mv + 2, '.') + 1) >= 5)) reqMajor = 21;
              else if (minor >= 17) reqMajor = 17;
              else reqMajor = 8;
            }
          }
        }
      }
      pan_json_free(jreq);
    }
    char* jresBuf = (char*)malloc(16384);
    if (jresBuf) {
      int ok = pan_mc_install_java(reqMajor, jresBuf, 16384);
      SendJsonResponse(s, ok ? 200 : 500, jresBuf);
      free(jresBuf);
    } else {
      SendJsonResponse(s, 500, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/status") == 0) {
    char* statusBuf = (char*)malloc(32768);
    if (statusBuf) {
      pan_mc_get_status_json(statusBuf, 32768);
      SendJsonResponse(s, 200, statusBuf);
      free(statusBuf);
    } else {
      SendJsonResponse(s, 500, "{\"state\":\"error\",\"progress\":100,\"step\":\"Sin memoria\",\"error\":\"Sin memoria\"}");
    }
  } else if (strcmp(rel, "api/local/hide-ui") == 0 && _stricmp(method, "POST") == 0) {
    SendJsonResponse(s, 200, "{\"ok\":true,\"hidden\":true}");
  } else if (strcmp(rel, "api/local/shutdown") == 0 && _stricmp(method, "POST") == 0) {
    SendJsonResponse(s, 200, "{\"ok\":true}");
    pan_mc_shutdown();
    InterlockedExchange(&g_shuttingDown, 1);
    if (g_trayHwnd) {
      PostMessageW(g_trayHwnd, WM_APP_SHUTDOWN, 0, 0);
    }
  } else if (strcmp(rel, "api/pc/download-app") == 0) {
    ServeFileW(
        s,
        g_selfPath,
        "application/vnd.microsoft.portable-executable",
        1,
        "Content-Disposition: attachment; filename=\"Pan-Launcher.exe\"\r\n");
  } else {
    ServeStaticRoute(s, rel);
  }

  free(buf);
  shutdown(s, SD_BOTH);
  closesocket(s);
  return 0;
}

static DWORD WINAPI AcceptLoopThread(LPVOID param) {
  (void)param;
  while (InterlockedCompareExchange(&g_shuttingDown, 0, 0) == 0) {
    SOCKET client = accept(g_listenSock, NULL, NULL);
    if (client == INVALID_SOCKET) {
      if (InterlockedCompareExchange(&g_shuttingDown, 0, 0) != 0) break;
      Sleep(25);
      continue;
    }
    HANDLE hThread = CreateThread(NULL, 0, HttpClientThread, (LPVOID)(uintptr_t)client, 0, NULL);
    if (hThread) {
      CloseHandle(hThread);
    } else {
      closesocket(client);
    }
  }
  return 0;
}

/* =========================================================================
 * System Tray Lifecycle Window
 * ========================================================================= */

static void AddTrayIcon(HWND hwnd) {
  NOTIFYICONDATAW nid;
  ZeroMemory(&nid, sizeof(nid));
  nid.cbSize = sizeof(nid);
  nid.hWnd = hwnd;
  nid.uID = ID_TRAY_ICON;
  nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
  nid.uCallbackMessage = WM_TRAY_CALLBACK;
  nid.hIcon = LoadIconW(g_hInst, MAKEINTRESOURCEW(1));
  _snwprintf(nid.szTip, 128, L"Pan-Launcher (%u)", (unsigned)g_port);
  Shell_NotifyIconW(NIM_ADD, &nid);
}

static void RemoveTrayIcon(HWND hwnd) {
  NOTIFYICONDATAW nid;
  ZeroMemory(&nid, sizeof(nid));
  nid.cbSize = sizeof(nid);
  nid.hWnd = hwnd;
  nid.uID = ID_TRAY_ICON;
  Shell_NotifyIconW(NIM_DELETE, &nid);
}

static LRESULT CALLBACK TrayWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_TRAY_CALLBACK:
      if (lParam == WM_LBUTTONDBLCLK || lParam == WM_LBUTTONUP) {
        OpenLauncherUi(g_panDir, g_port);
      } else if (lParam == WM_RBUTTONUP || lParam == WM_CONTEXTMENU) {
        POINT pt;
        GetCursorPos(&pt);
        HMENU hMenu = CreatePopupMenu();
        if (hMenu) {
          AppendMenuW(hMenu, MF_STRING, IDM_OPEN_UI, L"Abrir Pan-Launcher");
          AppendMenuW(hMenu, MF_SEPARATOR, 0, NULL);
          AppendMenuW(hMenu, MF_STRING, IDM_EXIT_APP, L"Cerrar Pan-Launcher (Salir)");
          SetForegroundWindow(hwnd);
          TrackPopupMenu(hMenu, TPM_BOTTOMALIGN | TPM_LEFTALIGN, pt.x, pt.y, 0, hwnd, NULL);
          PostMessageW(hwnd, WM_NULL, 0, 0);
          DestroyMenu(hMenu);
        }
      }
      return 0;

    case WM_COMMAND:
      if (LOWORD(wParam) == IDM_OPEN_UI) {
        OpenLauncherUi(g_panDir, g_port);
      } else if (LOWORD(wParam) == IDM_EXIT_APP) {
        PostMessageW(hwnd, WM_APP_SHUTDOWN, 0, 0);
      }
      return 0;

    case WM_APP_REOPEN_UI:
      if (InterlockedCompareExchange(&g_shuttingDown, 0, 0) == 0) {
        OpenLauncherUi(g_panDir, g_port);
      }
      return 0;

    case WM_APP_SHUTDOWN:
    case WM_CLOSE:
      InterlockedExchange(&g_shuttingDown, 1);
      RemoveTrayIcon(hwnd);
      if (g_listenSock != INVALID_SOCKET) {
        closesocket(g_listenSock);
        g_listenSock = INVALID_SOCKET;
      }
      pan_mc_shutdown();
      DestroyWindow(hwnd);
      return 0;

    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;

    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

/* =========================================================================
 * Entry Point
 * ========================================================================= */

static void OnMcExitReopenUi(void) {
  if (g_trayHwnd && InterlockedCompareExchange(&g_shuttingDown, 0, 0) == 0) {
    PostMessageW(g_trayHwnd, WM_APP_REOPEN_UI, 0, 0);
  }
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, PWSTR lpCmdLine, int nCmdShow) {
  (void)hPrev;
  (void)lpCmdLine;
  (void)nCmdShow;

  g_hInst = hInst;
  InitializeCriticalSection(&g_verCs);

  if (GetModuleFileNameW(NULL, g_selfPath, MAX_PATH) == 0) {
    g_selfPath[0] = L'\0';
  }

  wchar_t localApp[MAX_PATH];
  DWORD envLen = GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH);
  if (envLen == 0 || envLen >= MAX_PATH) {
    return 1;
  }
  _snwprintf(g_panDir, MAX_PATH, L"%ls\\Pan-launcher", localApp);
  g_panDir[MAX_PATH - 1] = L'\0';
  _snwprintf(g_appRoot, MAX_PATH, L"%ls\\app", g_panDir);
  g_appRoot[MAX_PATH - 1] = L'\0';

  {
    wchar_t indexCheck[MAX_PATH];
    _snwprintf(indexCheck, MAX_PATH, L"%ls\\index.html", g_appRoot);
    indexCheck[MAX_PATH - 1] = L'\0';
    if (!FileExistsW(indexCheck) && g_selfPath[0]) {
      wchar_t selfDir[MAX_PATH];
      wcsncpy(selfDir, g_selfPath, MAX_PATH - 1);
      selfDir[MAX_PATH - 1] = L'\0';
      wchar_t* slash = wcsrchr(selfDir, L'\\');
      if (slash) *slash = L'\0';
      wchar_t localCand[MAX_PATH];
      _snwprintf(localCand, MAX_PATH, L"%ls\\app\\index.html", selfDir);
      localCand[MAX_PATH - 1] = L'\0';
      if (FileExistsW(localCand)) {
        _snwprintf(g_appRoot, MAX_PATH, L"%ls\\app", selfDir);
        g_appRoot[MAX_PATH - 1] = L'\0';
        _snwprintf(indexCheck, MAX_PATH, L"%ls\\index.html", g_appRoot);
        indexCheck[MAX_PATH - 1] = L'\0';
      }
    }
    if (!FileExistsW(indexCheck)) {
      MessageBoxW(
          NULL,
          L"No se encontraron los archivos de la interfaz (app\\index.html).\n\nEjecuta Pan-Launcher-Setup.exe o Pan-Launcher-Windows.zip (Instalar-Guiado.cmd) para completar la instalación.",
          L"Pan-Launcher",
          MB_OK | MB_ICONERROR);
      return 1;
    }
  }

  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    MessageBoxW(NULL, L"No se pudo inicializar Winsock2 en Windows.", L"Pan-Launcher", MB_OK | MB_ICONERROR);
    return 1;
  }

  /* Single-instance check: if an existing native Pan-Launcher is running, open UI and exit */
  for (uint16_t p = 41735; p <= 41745; p++) {
    if (CheckNativeHostAlive(p)) {
      OpenLauncherUi(g_panDir, p);
      WSACleanup();
      return 0;
    }
  }

  /* Bind first free loopback port (41735..41755) */
  int bound = 0;
  for (uint16_t p = 41735; p <= 41755; p++) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) continue;

    struct sockaddr_in addr;
    ZeroMemory(&addr, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(p);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    if (bind(s, (struct sockaddr*)&addr, sizeof(addr)) == 0 && listen(s, 32) == 0) {
      g_listenSock = s;
      g_port = p;
      bound = 1;
      break;
    }
    closesocket(s);
  }

  if (!bound) {
    WSACleanup();
    MessageBoxW(
        NULL,
        L"No se pudo abrir ningún puerto local (41735-41755). Cierra instancias anteriores e inténtalo de nuevo.",
        L"Pan-Launcher",
        MB_OK | MB_ICONERROR);
    return 1;
  }

  pan_mc_init(g_panDir);
  pan_mc_set_reopen_ui_cb(OnMcExitReopenUi);

  WNDCLASSEXW wc;
  ZeroMemory(&wc, sizeof(wc));
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = TrayWndProc;
  wc.hInstance = hInst;
  wc.lpszClassName = L"PanLauncherNativeHostTray";
  RegisterClassExW(&wc);

  g_trayHwnd = CreateWindowExW(
      0,
      L"PanLauncherNativeHostTray",
      L"Pan-Launcher Host",
      WS_OVERLAPPED,
      0, 0, 0, 0,
      NULL, NULL, hInst, NULL);
  if (g_trayHwnd) {
    AddTrayIcon(g_trayHwnd);
  }

  HANDLE hAccept = CreateThread(NULL, 0, AcceptLoopThread, NULL, 0, NULL);
  if (hAccept) {
    CloseHandle(hAccept);
  }

  OpenLauncherUi(g_panDir, g_port);

  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  InterlockedExchange(&g_shuttingDown, 1);
  if (g_listenSock != INVALID_SOCKET) {
    closesocket(g_listenSock);
    g_listenSock = INVALID_SOCKET;
  }
  pan_mc_shutdown();
  WSACleanup();
  DeleteCriticalSection(&g_verCs);
  return 0;
}
