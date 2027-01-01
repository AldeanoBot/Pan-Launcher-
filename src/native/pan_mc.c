#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <shellapi.h>
#include <ctype.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "pan_mc.h"
#include "pan_json.h"
#include "pan_zip.h"

#ifndef WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
#define WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY 4
#endif

#ifndef WINHTTP_OPTION_REDIRECT_POLICY
#define WINHTTP_OPTION_REDIRECT_POLICY 88
#define WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS 2
#endif

#ifndef BCRYPT_SHA1_ALGORITHM
#define BCRYPT_SHA1_ALGORITHM L"SHA1"
#endif

#ifndef BCRYPT_MD5_ALGORITHM
#define BCRYPT_MD5_ALGORITHM L"MD5"
#endif

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 0x00000800
#endif

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3 0x00002000
#endif

/* =========================================================================
 * Thread-safe Status & Logs
 * ========================================================================= */

#define MAX_LOG_LINES 80
#define MAX_LINE_LEN 512

typedef struct {
  CRITICAL_SECTION cs;
  int initialized;
  volatile LONG launching;
  volatile LONG stop_requested;
  volatile LONG user_stopped;
  PanMcReopenUiFn reopen_ui_cb;
  char state[32];
  int progress;
  char step[512];
  char error[2048];
  DWORD pid;
  char mc_version[64];
  char instance_dir[1024];
  char logs[MAX_LOG_LINES][MAX_LINE_LEN];
  int log_count;
  wchar_t base_dir[MAX_PATH];
  HANDLE worker_thread;
  HANDLE child_process;
  char* pending_req_json;
  size_t pending_req_len;
} PanMcEngine;

static PanMcEngine g_mc = {0};

static void sanitize_json_str(const char* src, char* dst, size_t cap) {
  if (!dst || cap == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  size_t j = 0;
  for (size_t i = 0; src[i] && j + 8 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c == '"' || c == '\\') {
      dst[j++] = '\\';
      dst[j++] = (char)c;
    } else if (c == '\n') {
      dst[j++] = '\\';
      dst[j++] = 'n';
    } else if (c == '\r') {
      /* skip */
    } else if (c == '\t') {
      dst[j++] = ' ';
    } else if (c < 0x20) {
      dst[j++] = ' ';
    } else {
      dst[j++] = (char)c;
    }
  }
  dst[j] = '\0';
}

static void append_log_locked(const char* line) {
  if (!line || !line[0]) return;
  SYSTEMTIME st;
  GetLocalTime(&st);
  char formatted[MAX_LINE_LEN];
  _snprintf(formatted, sizeof(formatted), "[%02d:%02d:%02d] %s",
            (int)st.wHour, (int)st.wMinute, (int)st.wSecond, line);
  formatted[sizeof(formatted) - 1] = '\0';

  if (g_mc.log_count >= MAX_LOG_LINES) {
    memmove(g_mc.logs[0], g_mc.logs[1], (MAX_LOG_LINES - 1) * MAX_LINE_LEN);
    g_mc.log_count = MAX_LOG_LINES - 1;
  }
  strncpy(g_mc.logs[g_mc.log_count], formatted, MAX_LINE_LEN - 1);
  g_mc.logs[g_mc.log_count][MAX_LINE_LEN - 1] = '\0';
  g_mc.log_count++;
}

static void set_pan_status(
    const char* state,
    int progress,
    const char* step,
    const char* err_msg,
    DWORD proc_id,
    const char* mc_ver,
    const char* inst_dir) {
  EnterCriticalSection(&g_mc.cs);
  strncpy(g_mc.state, state ? state : "idle", sizeof(g_mc.state) - 1);
  g_mc.state[sizeof(g_mc.state) - 1] = '\0';
  g_mc.progress = progress;
  if (step) {
    strncpy(g_mc.step, step, sizeof(g_mc.step) - 1);
    g_mc.step[sizeof(g_mc.step) - 1] = '\0';
    append_log_locked(step);
  }
  if (err_msg && err_msg[0]) {
    strncpy(g_mc.error, err_msg, sizeof(g_mc.error) - 1);
    g_mc.error[sizeof(g_mc.error) - 1] = '\0';
    char eline[MAX_LINE_LEN];
    _snprintf(eline, sizeof(eline), "ERROR: %.480s", err_msg);
    eline[sizeof(eline) - 1] = '\0';
    append_log_locked(eline);
  } else if (err_msg) {
    g_mc.error[0] = '\0';
  }
  g_mc.pid = proc_id;
  if (mc_ver) {
    strncpy(g_mc.mc_version, mc_ver, sizeof(g_mc.mc_version) - 1);
    g_mc.mc_version[sizeof(g_mc.mc_version) - 1] = '\0';
  }
  if (inst_dir) {
    strncpy(g_mc.instance_dir, inst_dir, sizeof(g_mc.instance_dir) - 1);
    g_mc.instance_dir[sizeof(g_mc.instance_dir) - 1] = '\0';
  }
  LeaveCriticalSection(&g_mc.cs);
}

static void set_pan_statusf(const char* state, int progress, const char* fmt, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  buf[sizeof(buf) - 1] = '\0';
  set_pan_status(state, progress, buf, NULL, 0, NULL, NULL);
}

void pan_mc_init(const wchar_t* base_dir) {
  if (!g_mc.initialized) {
    InitializeCriticalSection(&g_mc.cs);
    g_mc.initialized = 1;
    strcpy(g_mc.state, "idle");
  }
  if (base_dir) {
    wcsncpy(g_mc.base_dir, base_dir, MAX_PATH - 1);
    g_mc.base_dir[MAX_PATH - 1] = L'\0';
  }
}

void pan_mc_set_reopen_ui_cb(PanMcReopenUiFn cb) {
  g_mc.reopen_ui_cb = cb;
}

void pan_mc_get_status_json(char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap == 0) return;
  if (!g_mc.initialized) {
    strncpy(out_buf, "{\"state\":\"idle\",\"progress\":0,\"step\":\"\",\"error\":null,\"pid\":null,\"logs\":[]}", out_cap - 1);
    out_buf[out_cap - 1] = '\0';
    return;
  }

  EnterCriticalSection(&g_mc.cs);
  char s_step[1024], s_err[4096], s_ver[128], s_inst[2048];
  sanitize_json_str(g_mc.step, s_step, sizeof(s_step));
  sanitize_json_str(g_mc.error, s_err, sizeof(s_err));
  sanitize_json_str(g_mc.mc_version, s_ver, sizeof(s_ver));
  sanitize_json_str(g_mc.instance_dir, s_inst, sizeof(s_inst));

  size_t pos = 0;
  int n = _snprintf(
      out_buf + pos, out_cap - pos,
      "{\"state\":\"%s\",\"progress\":%d,\"step\":\"%s\",\"error\":%s%s%s,\"pid\":",
      g_mc.state, g_mc.progress, s_step,
      g_mc.error[0] ? "\"" : "null",
      g_mc.error[0] ? s_err : "",
      g_mc.error[0] ? "\"" : "");
  if (n > 0) pos += (size_t)n;

  if (g_mc.pid > 0 && pos + 32 < out_cap) {
    n = _snprintf(out_buf + pos, out_cap - pos, "%lu", (unsigned long)g_mc.pid);
  } else if (pos + 16 < out_cap) {
    n = _snprintf(out_buf + pos, out_cap - pos, "null");
  } else {
    n = 0;
  }
  if (n > 0) pos += (size_t)n;

  if (pos + 256 < out_cap) {
    n = _snprintf(out_buf + pos, out_cap - pos,
                  ",\"mcVersion\":\"%s\",\"instanceDir\":\"%s\",\"logs\":[",
                  s_ver, s_inst);
    if (n > 0) pos += (size_t)n;
  }

  for (int i = 0; i < g_mc.log_count && pos + 64 < out_cap; i++) {
    char sl[1024];
    sanitize_json_str(g_mc.logs[i], sl, sizeof(sl));
    if (pos + strlen(sl) + 16 >= out_cap) break;
    n = _snprintf(out_buf + pos, out_cap - pos, "%s\"%s\"", (i > 0 ? "," : ""), sl);
    if (n > 0) pos += (size_t)n;
  }

  if (pos + 4 < out_cap) {
    out_buf[pos++] = ']';
    out_buf[pos++] = '}';
    out_buf[pos] = '\0';
  } else {
    out_buf[out_cap - 1] = '\0';
  }
  LeaveCriticalSection(&g_mc.cs);
}

/* =========================================================================
 * String / UTF-8 / Path Helpers
 * ========================================================================= */

static char* xstrdup(const char* s) {
  if (!s) return NULL;
  size_t len = strlen(s);
  char* p = (char*)malloc(len + 1);
  if (p) memcpy(p, s, len + 1);
  return p;
}

static int utf8_to_wide(const char* s, wchar_t* w, size_t wcap) {
  if (!s || !w || wcap == 0) return 0;
  int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, w, (int)wcap);
  if (n <= 0) {
    w[0] = L'\0';
    return 0;
  }
  return 1;
}

static int wide_to_utf8(const wchar_t* w, char* s, size_t scap) {
  if (!w || !s || scap == 0) return 0;
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, s, (int)scap, NULL, NULL);
  if (n <= 0) {
    s[0] = '\0';
    return 0;
  }
  return 1;
}

static void ensure_dir_w(const wchar_t* dir_path) {
  wchar_t tmp[MAX_PATH];
  wcsncpy(tmp, dir_path, MAX_PATH - 1);
  tmp[MAX_PATH - 1] = L'\0';
  for (wchar_t* p = tmp; *p; p++) {
    if (*p == L'\\' || *p == L'/') {
      *p = L'\\';
      if (p - tmp >= 2 && *(p - 1) != L':') {
        *p = L'\0';
        CreateDirectoryW(tmp, NULL);
        *p = L'\\';
      }
    }
  }
  CreateDirectoryW(tmp, NULL);
}

static void ensure_parent_dir_w(const wchar_t* file_path) {
  wchar_t dir[MAX_PATH];
  wcsncpy(dir, file_path, MAX_PATH - 1);
  dir[MAX_PATH - 1] = L'\0';
  wchar_t* sep = wcsrchr(dir, L'\\');
  if (!sep) sep = wcsrchr(dir, L'/');
  if (sep) {
    *sep = L'\0';
    ensure_dir_w(dir);
  }
}

static int file_exists_nonempty_w(const wchar_t* path) {
  WIN32_FILE_ATTRIBUTE_DATA fad;
  if (!GetFileAttributesExW(path, GetFileExInfoStandard, &fad)) return 0;
  if (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return 0;
  return (fad.nFileSizeHigh > 0 || fad.nFileSizeLow > 0);
}

static uint8_t* read_entire_file_w(const wchar_t* path, size_t* out_len) {
  HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                         NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return NULL;
  LARGE_INTEGER fs;
  if (!GetFileSizeEx(h, &fs) || fs.QuadPart < 0 || fs.QuadPart > 256LL * 1024LL * 1024LL) {
    CloseHandle(h);
    return NULL;
  }
  size_t sz = (size_t)fs.QuadPart;
  uint8_t* buf = (uint8_t*)malloc(sz + 1);
  if (!buf) {
    CloseHandle(h);
    return NULL;
  }
  size_t done = 0;
  while (done < sz) {
    DWORD chunk = (sz - done) > 65536 ? 65536 : (DWORD)(sz - done);
    DWORD rd = 0;
    if (!ReadFile(h, buf + done, chunk, &rd, NULL) || rd == 0) {
      free(buf);
      CloseHandle(h);
      return NULL;
    }
    done += rd;
  }
  CloseHandle(h);
  buf[sz] = '\0';
  if (out_len) *out_len = sz;
  return buf;
}

static int write_entire_file_w(const wchar_t* path, const void* data, size_t len) {
  ensure_parent_dir_w(path);
  HANDLE h = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return 0;
  const uint8_t* ptr = (const uint8_t*)data;
  size_t done = 0;
  while (done < len) {
    DWORD chunk = (len - done) > 65536 ? 65536 : (DWORD)(len - done);
    DWORD wr = 0;
    if (!WriteFile(h, ptr + done, chunk, &wr, NULL) || wr != chunk) {
      CloseHandle(h);
      return 0;
    }
    done += wr;
  }
  CloseHandle(h);
  return 1;
}

/* =========================================================================
 * Shared Player State Persistence (across all versions, loaders & modes)
 * ========================================================================= */

static uint64_t file_mtime_u64_w(const wchar_t* path) {
  WIN32_FILE_ATTRIBUTE_DATA fad;
  if (!GetFileAttributesExW(path, GetFileExInfoStandard, &fad)) return 0;
  if (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) return 0;
  if (fad.nFileSizeHigh == 0 && fad.nFileSizeLow == 0) return 0;
  return (((uint64_t)fad.ftLastWriteTime.dwHighDateTime) << 32) |
         (uint64_t)fad.ftLastWriteTime.dwLowDateTime;
}

static int is_reparse_dir_w(const wchar_t* path) {
  DWORD attr = GetFileAttributesW(path);
  if (attr == INVALID_FILE_ATTRIBUTES) return 0;
  return (attr & FILE_ATTRIBUTE_DIRECTORY) && (attr & FILE_ATTRIBUTE_REPARSE_POINT);
}

static int is_regular_dir_w(const wchar_t* path) {
  DWORD attr = GetFileAttributesW(path);
  if (attr == INVALID_FILE_ATTRIBUTES) return 0;
  return (attr & FILE_ATTRIBUTE_DIRECTORY) && !(attr & FILE_ATTRIBUTE_REPARSE_POINT);
}

static int copy_file_w_safe(const wchar_t* src, const wchar_t* dst) {
  if (!file_exists_nonempty_w(src)) return 0;
  ensure_parent_dir_w(dst);
  return CopyFileW(src, dst, FALSE) ? 1 : 0;
}

static void sync_shared_file_newest_w(const wchar_t* shared_file, const wchar_t* inst_file) {
  uint64_t s_mt = file_mtime_u64_w(shared_file);
  uint64_t i_mt = file_mtime_u64_w(inst_file);
  if (s_mt == 0 && i_mt == 0) return;
  if (s_mt > i_mt) {
    copy_file_w_safe(shared_file, inst_file);
  } else if (i_mt > s_mt) {
    copy_file_w_safe(inst_file, shared_file);
  }
}

static int dir_has_entries_w(const wchar_t* dir) {
  wchar_t search[MAX_PATH];
  _snwprintf(search, MAX_PATH, L"%ls\\*", dir);
  search[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(search, &fd);
  if (h == INVALID_HANDLE_VALUE) return 0;
  int found = 0;
  do {
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    found = 1;
    break;
  } while (FindNextFileW(h, &fd));
  FindClose(h);
  return found;
}

static void sync_dir_recursive_newer_w(const wchar_t* src_dir, const wchar_t* dst_dir) {
  if (!is_regular_dir_w(src_dir)) return;
  ensure_dir_w(dst_dir);
  wchar_t search[MAX_PATH];
  _snwprintf(search, MAX_PATH, L"%ls\\*", src_dir);
  search[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(search, &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) continue;
    wchar_t s_sub[MAX_PATH], d_sub[MAX_PATH];
    _snwprintf(s_sub, MAX_PATH, L"%ls\\%ls", src_dir, fd.cFileName);
    _snwprintf(d_sub, MAX_PATH, L"%ls\\%ls", dst_dir, fd.cFileName);
    s_sub[MAX_PATH - 1] = L'\0';
    d_sub[MAX_PATH - 1] = L'\0';
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      sync_dir_recursive_newer_w(s_sub, d_sub);
    } else {
      uint64_t s_mt = file_mtime_u64_w(s_sub);
      uint64_t d_mt = file_mtime_u64_w(d_sub);
      if (s_mt > d_mt) {
        copy_file_w_safe(s_sub, d_sub);
      }
    }
  } while (FindNextFileW(h, &fd));
  FindClose(h);
}

static void remove_regular_dir_tree_w(const wchar_t* dir) {
  if (is_reparse_dir_w(dir)) {
    RemoveDirectoryW(dir);
    return;
  }
  if (!is_regular_dir_w(dir)) return;
  wchar_t search[MAX_PATH];
  _snwprintf(search, MAX_PATH, L"%ls\\*", dir);
  search[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(search, &fd);
  if (h != INVALID_HANDLE_VALUE) {
    do {
      if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
      wchar_t sub[MAX_PATH];
      _snwprintf(sub, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
      sub[MAX_PATH - 1] = L'\0';
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) {
        RemoveDirectoryW(sub);
      } else if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        remove_regular_dir_tree_w(sub);
      } else {
        SetFileAttributesW(sub, FILE_ATTRIBUTE_NORMAL);
        DeleteFileW(sub);
      }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
  }
  RemoveDirectoryW(dir);
}

static int create_dir_junction_w(const wchar_t* link_dir, const wchar_t* target_dir) {
  wchar_t comspec[MAX_PATH] = L"cmd.exe";
  DWORD n = GetEnvironmentVariableW(L"ComSpec", comspec, MAX_PATH);
  if (n == 0 || n >= MAX_PATH) wcscpy(comspec, L"cmd.exe");

  wchar_t cmdline[MAX_PATH * 3];
  _snwprintf(cmdline, MAX_PATH * 3, L"\"%ls\" /c mklink /J \"%ls\" \"%ls\"",
             comspec, link_dir, target_dir);
  cmdline[MAX_PATH * 3 - 1] = L'\0';

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;

  if (!CreateProcessW(NULL, cmdline, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
    return 0;
  }
  WaitForSingleObject(pi.hProcess, 5000);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return is_reparse_dir_w(link_dir);
}

static void migrate_and_link_dir_w(const wchar_t* inst_sub, const wchar_t* shared_sub) {
  ensure_dir_w(shared_sub);
  if (is_reparse_dir_w(inst_sub)) {
    return;
  }
  if (is_regular_dir_w(inst_sub)) {
    sync_dir_recursive_newer_w(inst_sub, shared_sub);
    remove_regular_dir_tree_w(inst_sub);
  }
  if (!create_dir_junction_w(inst_sub, shared_sub)) {
    ensure_dir_w(inst_sub);
    sync_dir_recursive_newer_w(shared_sub, inst_sub);
  }
}

static void bootstrap_shared_from_instances_w(const wchar_t* base_dir, const wchar_t* shared_dir) {
  static const wchar_t* kSharedDirs[] = {L"saves", L"resourcepacks", L"shaderpacks", L"screenshots"};
  static const wchar_t* kSharedFiles[] = {L"servers.dat", L"servers.dat_old", L"optionsof.txt", L"options.txt"};

  ensure_dir_w(shared_dir);
  for (int i = 0; i < 4; i++) {
    wchar_t sd[MAX_PATH];
    _snwprintf(sd, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedDirs[i]);
    ensure_dir_w(sd);
  }

  wchar_t inst_root[MAX_PATH], search[MAX_PATH];
  _snwprintf(inst_root, MAX_PATH, L"%ls\\instances", base_dir);
  _snwprintf(search, MAX_PATH, L"%ls\\*", inst_root);
  search[MAX_PATH - 1] = L'\0';

  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(search, &fd);
  if (h == INVALID_HANDLE_VALUE) return;

  uint64_t best_mt[4];
  wchar_t best_path[4][MAX_PATH];
  for (int f = 0; f < 4; f++) {
    wchar_t sf[MAX_PATH];
    _snwprintf(sf, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedFiles[f]);
    best_mt[f] = file_mtime_u64_w(sf);
    best_path[f][0] = L'\0';
  }
  int dir_empty[4];
  for (int d = 0; d < 4; d++) {
    wchar_t sd[MAX_PATH];
    _snwprintf(sd, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedDirs[d]);
    dir_empty[d] = !dir_has_entries_w(sd);
  }

  do {
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    wchar_t idir[MAX_PATH];
    _snwprintf(idir, MAX_PATH, L"%ls\\%ls", inst_root, fd.cFileName);
    idir[MAX_PATH - 1] = L'\0';

    for (int f = 0; f < 4; f++) {
      /* For options.txt only bootstrap when shared/options.txt does not exist yet */
      if (f == 3 && best_mt[3] > 0 && best_path[3][0] == L'\0') continue;
      wchar_t cand[MAX_PATH];
      _snwprintf(cand, MAX_PATH, L"%ls\\%ls", idir, kSharedFiles[f]);
      uint64_t mt = file_mtime_u64_w(cand);
      if (mt > best_mt[f]) {
        best_mt[f] = mt;
        wcsncpy(best_path[f], cand, MAX_PATH - 1);
        best_path[f][MAX_PATH - 1] = L'\0';
      }
    }

    for (int d = 0; d < 4; d++) {
      if (!dir_empty[d]) continue;
      wchar_t isub[MAX_PATH], ssub[MAX_PATH];
      _snwprintf(isub, MAX_PATH, L"%ls\\%ls", idir, kSharedDirs[d]);
      _snwprintf(ssub, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedDirs[d]);
      if (is_regular_dir_w(isub)) {
        sync_dir_recursive_newer_w(isub, ssub);
      }
    }
  } while (FindNextFileW(h, &fd));
  FindClose(h);

  for (int f = 0; f < 4; f++) {
    if (best_path[f][0]) {
      wchar_t sf[MAX_PATH];
      _snwprintf(sf, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedFiles[f]);
      copy_file_w_safe(best_path[f], sf);
    }
  }
}

static void sync_mc_state_to_instance_w(const wchar_t* base_dir, const wchar_t* instance_dir, wchar_t shared_dir_out[MAX_PATH]) {
  static const wchar_t* kSharedDirs[] = {L"saves", L"resourcepacks", L"shaderpacks", L"screenshots"};
  static const wchar_t* kSharedFiles[] = {L"servers.dat", L"servers.dat_old", L"optionsof.txt", L"options.txt"};

  _snwprintf(shared_dir_out, MAX_PATH, L"%ls\\shared", base_dir);
  shared_dir_out[MAX_PATH - 1] = L'\0';

  bootstrap_shared_from_instances_w(base_dir, shared_dir_out);

  for (int d = 0; d < 4; d++) {
    wchar_t isub[MAX_PATH], ssub[MAX_PATH];
    _snwprintf(isub, MAX_PATH, L"%ls\\%ls", instance_dir, kSharedDirs[d]);
    _snwprintf(ssub, MAX_PATH, L"%ls\\%ls", shared_dir_out, kSharedDirs[d]);
    migrate_and_link_dir_w(isub, ssub);
  }

  for (int f = 0; f < 4; f++) {
    wchar_t sf[MAX_PATH], inf[MAX_PATH];
    _snwprintf(sf, MAX_PATH, L"%ls\\%ls", shared_dir_out, kSharedFiles[f]);
    _snwprintf(inf, MAX_PATH, L"%ls\\%ls", instance_dir, kSharedFiles[f]);
    sync_shared_file_newest_w(sf, inf);
  }
}

static void sync_mc_state_back_w(const wchar_t* instance_dir, const wchar_t* shared_dir) {
  if (!instance_dir || !instance_dir[0] || !shared_dir || !shared_dir[0]) return;
  static const wchar_t* kSharedDirs[] = {L"saves", L"resourcepacks", L"shaderpacks", L"screenshots"};
  static const wchar_t* kSharedFiles[] = {L"servers.dat", L"servers.dat_old", L"optionsof.txt", L"options.txt"};

  ensure_dir_w(shared_dir);
  for (int f = 0; f < 4; f++) {
    wchar_t sf[MAX_PATH], inf[MAX_PATH];
    _snwprintf(sf, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedFiles[f]);
    _snwprintf(inf, MAX_PATH, L"%ls\\%ls", instance_dir, kSharedFiles[f]);
    uint64_t i_mt = file_mtime_u64_w(inf);
    uint64_t s_mt = file_mtime_u64_w(sf);
    if (i_mt > 0 && i_mt >= s_mt) {
      copy_file_w_safe(inf, sf);
    }
  }
  for (int d = 0; d < 4; d++) {
    wchar_t isub[MAX_PATH], ssub[MAX_PATH];
    _snwprintf(isub, MAX_PATH, L"%ls\\%ls", instance_dir, kSharedDirs[d]);
    _snwprintf(ssub, MAX_PATH, L"%ls\\%ls", shared_dir, kSharedDirs[d]);
    if (is_regular_dir_w(isub)) {
      sync_dir_recursive_newer_w(isub, ssub);
    }
  }
  {
    wchar_t scfg[MAX_PATH], icfg[MAX_PATH], scfg_dir[MAX_PATH];
    _snwprintf(scfg_dir, MAX_PATH, L"%ls\\config", shared_dir);
    ensure_dir_w(scfg_dir);
    _snwprintf(scfg, MAX_PATH, L"%ls\\pan-client.json", scfg_dir);
    _snwprintf(icfg, MAX_PATH, L"%ls\\config\\pan-client.json", instance_dir);
    uint64_t i_mt = file_mtime_u64_w(icfg);
    uint64_t s_mt = file_mtime_u64_w(scfg);
    if (i_mt > 0 && i_mt >= s_mt) {
      copy_file_w_safe(icfg, scfg);
    }
  }
}

/* =========================================================================
 * BCrypt SHA-1 & MD5
 * ========================================================================= */

static int compute_file_sha1_hex(const wchar_t* path, char out_hex[41]) {
  size_t len = 0;
  uint8_t* buf = read_entire_file_w(path, &len);
  if (!buf) return 0;

  BCRYPT_ALG_HANDLE hAlg = NULL;
  BCRYPT_HASH_HANDLE hHash = NULL;
  uint8_t digest[20];
  int ok = 0;

  if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA1_ALGORITHM, NULL, 0) == 0) {
    if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) == 0) {
      if (BCryptHashData(hHash, buf, (ULONG)len, 0) == 0 &&
          BCryptFinishHash(hHash, digest, sizeof(digest), 0) == 0) {
        static const char hex[] = "0123456789abcdef";
        for (int i = 0; i < 20; i++) {
          out_hex[i * 2] = hex[(digest[i] >> 4) & 0xF];
          out_hex[i * 2 + 1] = hex[digest[i] & 0xF];
        }
        out_hex[40] = '\0';
        ok = 1;
      }
      BCryptDestroyHash(hHash);
    }
    BCryptCloseAlgorithmProvider(hAlg, 0);
  }
  free(buf);
  return ok;
}

static void compute_offline_uuid(const char* username, char out_hex[33]) {
  char input[256];
  _snprintf(input, sizeof(input), "OfflinePlayer:%s", username && username[0] ? username : "PanWarrior");
  input[sizeof(input) - 1] = '\0';

  uint8_t digest[16] = {0};
  BCRYPT_ALG_HANDLE hAlg = NULL;
  BCRYPT_HASH_HANDLE hHash = NULL;
  if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_MD5_ALGORITHM, NULL, 0) == 0) {
    if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) == 0) {
      if (BCryptHashData(hHash, (PUCHAR)input, (ULONG)strlen(input), 0) == 0) {
        BCryptFinishHash(hHash, digest, sizeof(digest), 0);
      }
      BCryptDestroyHash(hHash);
    }
    BCryptCloseAlgorithmProvider(hAlg, 0);
  }
  digest[6] = (uint8_t)((digest[6] & 0x0Fu) | 0x30u);
  digest[8] = (uint8_t)((digest[8] & 0x3Fu) | 0x80u);
  static const char hex[] = "0123456789abcdef";
  for (int i = 0; i < 16; i++) {
    out_hex[i * 2] = hex[(digest[i] >> 4) & 0xF];
    out_hex[i * 2 + 1] = hex[digest[i] & 0xF];
  }
  out_hex[32] = '\0';
}

/* =========================================================================
 * WinHTTP Client (Redirects + Streaming to File / Memory)
 * ========================================================================= */

static HINTERNET create_winhttp_session(void) {
  HINTERNET h = WinHttpOpen(L"PanLauncher/2.4 (Windows)", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                            WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!h) {
    h = WinHttpOpen(L"PanLauncher/2.4 (Windows)", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                    WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  }
  if (h) {
    DWORD protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
    WinHttpSetOption(h, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos));
    WinHttpSetTimeouts(h, 8000, 12000, 15000, 60000);
  }
  return h;
}

static int http_fetch_once_ex(
    HINTERNET hSession,
    const char* url_utf8,
    const wchar_t* dest_file,
    char** out_mem,
    size_t* out_mem_len,
    DWORD* out_status,
    char* err_buf,
    size_t err_cap) {
  if (out_status) *out_status = 0;
  wchar_t wurl[2048];
  if (!utf8_to_wide(url_utf8, wurl, 2048)) {
    if (err_buf) _snprintf(err_buf, err_cap, "URL inválida");
    return 0;
  }

  wchar_t host[256] = {0};
  wchar_t path_buf[1792] = {0};
  wchar_t extra[512] = {0};
  URL_COMPONENTS uc;
  ZeroMemory(&uc, sizeof(uc));
  uc.dwStructSize = sizeof(uc);
  uc.lpszHostName = host;
  uc.dwHostNameLength = 256;
  uc.lpszUrlPath = path_buf;
  uc.dwUrlPathLength = 1500;
  uc.lpszExtraInfo = extra;
  uc.dwExtraInfoLength = 512;

  if (!WinHttpCrackUrl(wurl, 0, 0, &uc)) {
    if (err_buf) _snprintf(err_buf, err_cap, "No se pudo analizar URL (%lu)", GetLastError());
    return 0;
  }

  wchar_t full_path[2048];
  _snwprintf(full_path, 2048, L"%ls%ls", path_buf[0] ? path_buf : L"/", extra);
  full_path[2047] = L'\0';

  HINTERNET hConnect = WinHttpConnect(hSession, host, uc.nPort, 0);
  if (!hConnect) {
    if (err_buf) _snprintf(err_buf, err_cap, "Error conectando al servidor (%lu)", GetLastError());
    return 0;
  }

  DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
  HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"GET", full_path, NULL,
                                          WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    if (err_buf) _snprintf(err_buf, err_cap, "Error creando petición HTTP (%lu)", GetLastError());
    return 0;
  }

  DWORD redir = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
  WinHttpSetOption(hRequest, WINHTTP_OPTION_REDIRECT_POLICY, &redir, sizeof(redir));
  if (!dest_file) {
    const wchar_t* hdrs = L"Accept: application/json, application/xml, text/plain, */*\r\n";
    WinHttpAddRequestHeaders(hRequest, hdrs, (ULONG)-1L, WINHTTP_ADDREQ_FLAG_ADD);
  }

  if (!WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
      !WinHttpReceiveResponse(hRequest, NULL)) {
    DWORD le = GetLastError();
    WinHttpCloseHandle(hRequest);
    WinHttpCloseHandle(hConnect);
    if (err_buf) _snprintf(err_buf, err_cap, "Sin respuesta de red (%lu)", le);
    return 0;
  }

  DWORD status_code = 0;
  DWORD sc_len = sizeof(status_code);
  WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                      WINHTTP_HEADER_NAME_BY_INDEX, &status_code, &sc_len, WINHTTP_NO_HEADER_INDEX);
  if (out_status) *out_status = status_code;
  if (status_code < 200 || status_code >= 300) {
    WinHttpCloseHandle(hRequest);
    WinHttpCloseHandle(hConnect);
    if (err_buf) _snprintf(err_buf, err_cap, "HTTP %lu", (unsigned long)status_code);
    return 0;
  }

  HANDLE hFile = INVALID_HANDLE_VALUE;
  wchar_t tmp_path[MAX_PATH] = {0};
  if (dest_file) {
    ensure_parent_dir_w(dest_file);
    _snwprintf(tmp_path, MAX_PATH, L"%ls.tmp.%lu", dest_file, (unsigned long)GetCurrentThreadId());
    tmp_path[MAX_PATH - 1] = L'\0';
    hFile = CreateFileW(tmp_path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) {
      WinHttpCloseHandle(hRequest);
      WinHttpCloseHandle(hConnect);
      if (err_buf) _snprintf(err_buf, err_cap, "No se pudo crear archivo en disco (%lu)", GetLastError());
      return 0;
    }
  }

  char* mem_buf = NULL;
  size_t mem_len = 0;
  size_t mem_cap = 0;
  if (!dest_file) {
    mem_cap = 8192;
    mem_buf = (char*)malloc(mem_cap);
  }

  uint8_t chunk[32768];
  int ok = 1;
  for (;;) {
    DWORD avail = 0;
    if (!WinHttpQueryDataAvailable(hRequest, &avail)) {
      ok = 0;
      break;
    }
    if (avail == 0) break;

    while (avail > 0) {
      DWORD to_read = avail > sizeof(chunk) ? (DWORD)sizeof(chunk) : avail;
      DWORD rd = 0;
      if (!WinHttpReadData(hRequest, chunk, to_read, &rd)) {
        ok = 0;
        break;
      }
      if (rd == 0) break;
      avail -= rd;

      if (hFile != INVALID_HANDLE_VALUE) {
        DWORD wr = 0;
        if (!WriteFile(hFile, chunk, rd, &wr, NULL) || wr != rd) {
          ok = 0;
          break;
        }
      } else {
        if (mem_len + rd + 1 > mem_cap) {
          size_t ncap = mem_cap * 2;
          while (ncap < mem_len + rd + 1) ncap *= 2;
          if (ncap > 64u * 1024u * 1024u) {
            ok = 0;
            break;
          }
          char* nb = (char*)realloc(mem_buf, ncap);
          if (!nb) {
            ok = 0;
            break;
          }
          mem_buf = nb;
          mem_cap = ncap;
        }
        memcpy(mem_buf + mem_len, chunk, rd);
        mem_len += rd;
      }
    }
    if (!ok) break;
  }

  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);

  if (hFile != INVALID_HANDLE_VALUE) {
    CloseHandle(hFile);
    if (ok) {
      if (!MoveFileExW(tmp_path, dest_file, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp_path);
        if (err_buf) _snprintf(err_buf, err_cap, "Error moviendo archivo descargado (%lu)", GetLastError());
        return 0;
      }
    } else {
      DeleteFileW(tmp_path);
      if (err_buf) _snprintf(err_buf, err_cap, "Descarga interrumpida");
      return 0;
    }
    return 1;
  }

  if (!ok || !mem_buf) {
    free(mem_buf);
    if (err_buf) _snprintf(err_buf, err_cap, "Error leyendo respuesta HTTP");
    return 0;
  }
  mem_buf[mem_len] = '\0';
  *out_mem = mem_buf;
  *out_mem_len = mem_len;
  return 1;
}

static int http_download_file(
    HINTERNET hSession,
    const char* url,
    const wchar_t* dest_file,
    const char* expected_sha1,
    char* err_buf,
    size_t err_cap) {
  if (file_exists_nonempty_w(dest_file)) {
    if (!expected_sha1 || !expected_sha1[0]) return 1;
    char actual[41];
    if (compute_file_sha1_hex(dest_file, actual) && _stricmp(actual, expected_sha1) == 0) {
      return 1;
    }
  }

  for (int attempt = 1; attempt <= 3; attempt++) {
    char local_err[256] = {0};
    DWORD status_code = 0;
    if (http_fetch_once_ex(hSession, url, dest_file, NULL, NULL, &status_code, local_err, sizeof(local_err))) {
      if (expected_sha1 && expected_sha1[0]) {
        char actual[41] = {0};
        if (!compute_file_sha1_hex(dest_file, actual) || _stricmp(actual, expected_sha1) != 0) {
          DeleteFileW(dest_file);
          _snprintf(local_err, sizeof(local_err), "SHA1 inválido (esperado %s)", expected_sha1);
          if (attempt == 3 && err_buf) {
            _snprintf(err_buf, err_cap, "Error descargando %s: %s", url, local_err);
          }
          Sleep((DWORD)(attempt * 300));
          continue;
        }
      }
      return 1;
    }
    if (status_code == 400 || status_code == 404) {
      if (err_buf) _snprintf(err_buf, err_cap, "Error descargando %s: %s", url, local_err);
      return 0;
    }
    if (attempt == 3 && err_buf) {
      _snprintf(err_buf, err_cap, "Error descargando %s: %s", url, local_err);
    }
    Sleep((DWORD)(attempt * 300));
  }
  return 0;
}

static char* http_get_text_status(
    HINTERNET hSession,
    const char* url,
    size_t* out_len,
    DWORD* out_status,
    char* err_buf,
    size_t err_cap) {
  if (out_status) *out_status = 0;
  for (int attempt = 1; attempt <= 3; attempt++) {
    char* mem = NULL;
    size_t mlen = 0;
    DWORD sc = 0;
    char local_err[256] = {0};
    if (http_fetch_once_ex(hSession, url, NULL, &mem, &mlen, &sc, local_err, sizeof(local_err))) {
      if (out_status) *out_status = sc;
      if (out_len) *out_len = mlen;
      return mem;
    }
    if (out_status) *out_status = sc;
    if (sc == 400 || sc == 404) {
      if (err_buf) _snprintf(err_buf, err_cap, "HTTP %lu", (unsigned long)sc);
      return NULL;
    }
    if (attempt == 3 && err_buf) {
      _snprintf(err_buf, err_cap, "Error consultando %s: %s", url, local_err);
    }
    Sleep((DWORD)(attempt * 300));
  }
  return NULL;
}

static char* http_get_text(
    HINTERNET hSession,
    const char* url,
    size_t* out_len,
    char* err_buf,
    size_t err_cap) {
  return http_get_text_status(hSession, url, out_len, NULL, err_buf, err_cap);
}

static PanJsonValue* http_get_json_status(
    HINTERNET hSession,
    const char* url,
    DWORD* out_status,
    char* err_buf,
    size_t err_cap) {
  size_t mlen = 0;
  char* mem = http_get_text_status(hSession, url, &mlen, out_status, err_buf, err_cap);
  if (!mem) return NULL;
  PanJsonValue* v = pan_json_parse(mem, mlen);
  free(mem);
  if (!v && err_buf) _snprintf(err_buf, err_cap, "JSON inválido desde %s", url);
  return v;
}

static PanJsonValue* http_get_json(
    HINTERNET hSession,
    const char* url,
    char* err_buf,
    size_t err_cap) {
  return http_get_json_status(hSession, url, NULL, err_buf, err_cap);
}

/* =========================================================================
 * Dynamic Collections & Zip Native DLL Extractor
 * ========================================================================= */

typedef struct {
  char** items;
  size_t count;
  size_t cap;
} PanStrList;

static void strlist_add(PanStrList* l, const char* s) {
  if (!s) return;
  if (l->count >= l->cap) {
    size_t ncap = l->cap ? l->cap * 2 : 16;
    char** ni = (char**)realloc(l->items, ncap * sizeof(char*));
    if (!ni) return;
    l->items = ni;
    l->cap = ncap;
  }
  l->items[l->count++] = xstrdup(s);
}

static int strlist_contains(const PanStrList* l, const char* s) {
  if (!s) return 0;
  for (size_t i = 0; i < l->count; i++) {
    if (strcmp(l->items[i], s) == 0) return 1;
  }
  return 0;
}

static void strlist_free(PanStrList* l) {
  for (size_t i = 0; i < l->count; i++) free(l->items[i]);
  free(l->items);
  l->items = NULL;
  l->count = 0;
  l->cap = 0;
}

typedef struct {
  char* key;
  wchar_t* val;
} PanCpEntry;

typedef struct {
  PanCpEntry* items;
  size_t count;
  size_t cap;
} PanCpMap;

static void cpmap_set(PanCpMap* m, const char* key, const wchar_t* val) {
  for (size_t i = 0; i < m->count; i++) {
    if (strcmp(m->items[i].key, key) == 0) {
      free(m->items[i].val);
      m->items[i].val = _wcsdup(val);
      return;
    }
  }
  if (m->count >= m->cap) {
    size_t ncap = m->cap ? m->cap * 2 : 64;
    PanCpEntry* ni = (PanCpEntry*)realloc(m->items, ncap * sizeof(PanCpEntry));
    if (!ni) return;
    m->items = ni;
    m->cap = ncap;
  }
  m->items[m->count].key = xstrdup(key);
  m->items[m->count].val = _wcsdup(val);
  m->count++;
}

static const wchar_t* cpmap_find(const PanCpMap* m, const char* key) {
  if (!m || !key) return NULL;
  for (size_t i = 0; i < m->count; i++) {
    if (strcmp(m->items[i].key, key) == 0) return m->items[i].val;
  }
  return NULL;
}

static void cpmap_free(PanCpMap* m) {
  for (size_t i = 0; i < m->count; i++) {
    free(m->items[i].key);
    free(m->items[i].val);
  }
  free(m->items);
  m->items = NULL;
  m->count = 0;
  m->cap = 0;
}

static int is_safe_rel_path_a(const char* rel) {
  if (!rel || !rel[0] || rel[0] == '/' || rel[0] == '\\' ||
      strstr(rel, "..") != NULL || strchr(rel, ':') != NULL) {
    return 0;
  }
  return 1;
}

static int is_safe_version_token_a(const char* val) {
  if (!val || !val[0]) return 0;
  size_t len = strlen(val);
  if (len == 0 || len > 64 || strstr(val, "..") != NULL) return 0;
  unsigned char first = (unsigned char)val[0];
  if (!isalnum(first)) return 0;
  for (size_t i = 0; val[i]; i++) {
    unsigned char c = (unsigned char)val[i];
    if (!(isalnum(c) || c == '.' || c == '_' || c == '+' || c == '-')) return 0;
  }
  return 1;
}

static int is_legacy_pack_mc_version_a(const char* mc_ver) {
  if (!mc_ver) return 0;
  if (strncmp(mc_ver, "1.", 2) != 0) return 0;
  int minor = atoi(mc_ver + 2);
  return minor > 0 && minor <= 12;
}

static void delete_tree_w(const wchar_t* dir) {
  if (!dir || !dir[0]) return;
  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*", dir);
  pattern[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(pattern, &fd);
  if (h != INVALID_HANDLE_VALUE) {
    do {
      if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
      wchar_t full[MAX_PATH];
      _snwprintf(full, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
      full[MAX_PATH - 1] = L'\0';
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        delete_tree_w(full);
      } else {
        DeleteFileW(full);
      }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
  }
  RemoveDirectoryW(dir);
}

static int extract_full_zip_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)idx;
  (void)total;
  const wchar_t* target_dir = (const wchar_t*)user;
  if (!is_safe_rel_path_a(name)) return 0;
  wchar_t wrel[512];
  if (!utf8_to_wide(name, wrel, 512)) return 0;
  for (int i = 0; wrel[i]; i++) {
    if (wrel[i] == L'/') wrel[i] = L'\\';
  }
  wchar_t raw_dest[MAX_PATH], canon_base[MAX_PATH], dest[MAX_PATH];
  if (_snwprintf(raw_dest, MAX_PATH, L"%ls\\%ls", target_dir, wrel) >= MAX_PATH) return 0;
  raw_dest[MAX_PATH - 1] = L'\0';
  DWORD bl = GetFullPathNameW(target_dir, MAX_PATH, canon_base, NULL);
  DWORD dl = GetFullPathNameW(raw_dest, MAX_PATH, dest, NULL);
  if (bl == 0 || bl >= MAX_PATH || dl == 0 || dl >= MAX_PATH) return 0;
  if (_wcsnicmp(dest, canon_base, bl) != 0 || (dest[bl] != L'\\' && dest[bl] != L'\0')) return 0;
  return write_entire_file_w(dest, data, data_len);
}

typedef struct {
  const wchar_t* target_dir;
  char top_root[128];
  int single_root;
  int seen_any;
} PanStripZipCtx;

static int strip_zip_inspect_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)data;
  (void)data_len;
  (void)idx;
  (void)total;
  PanStripZipCtx* ctx = (PanStripZipCtx*)user;
  if (!is_safe_rel_path_a(name)) return 0;
  const char* slash = strchr(name, '/');
  if (!slash || slash == name) {
    ctx->single_root = 0;
    return 1;
  }
  size_t rlen = (size_t)(slash - name);
  if (rlen >= sizeof(ctx->top_root)) {
    ctx->single_root = 0;
    return 1;
  }
  if (!ctx->seen_any) {
    memcpy(ctx->top_root, name, rlen);
    ctx->top_root[rlen] = '\0';
    ctx->seen_any = 1;
  } else if (ctx->single_root) {
    if (strlen(ctx->top_root) != rlen || strncmp(ctx->top_root, name, rlen) != 0) {
      ctx->single_root = 0;
    }
  }
  return 1;
}

static int strip_zip_extract_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)idx;
  (void)total;
  PanStripZipCtx* ctx = (PanStripZipCtx*)user;
  const char* rel = name;
  if (ctx->single_root && ctx->top_root[0]) {
    size_t rlen = strlen(ctx->top_root);
    if (strncmp(name, ctx->top_root, rlen) == 0 && name[rlen] == '/') {
      rel = name + rlen + 1;
    }
  }
  if (!rel[0]) return 1;
  return extract_full_zip_cb(rel, data, data_len, 0, 0, (void*)ctx->target_dir);
}

static int extract_zip_strip_root_w(const uint8_t* zbuf, size_t zlen, const wchar_t* target_dir) {
  PanStripZipCtx ctx;
  ZeroMemory(&ctx, sizeof(ctx));
  ctx.target_dir = target_dir;
  ctx.single_root = 1;
  if (!pan_zip_extract_memory(zbuf, zlen, strip_zip_inspect_cb, &ctx)) return 0;
  return pan_zip_extract_memory(zbuf, zlen, strip_zip_extract_cb, &ctx);
}

static int extract_installer_maven_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)idx;
  (void)total;
  const wchar_t* libs_dir = (const wchar_t*)user;
  if (strncmp(name, "maven/", 6) != 0) return 1;
  const char* rel = name + 6;
  if (!rel[0] || rel[strlen(rel) - 1] == '/' || !is_safe_rel_path_a(rel)) return 1;
  wchar_t wrel[512];
  if (!utf8_to_wide(rel, wrel, 512)) return 1;
  for (int i = 0; wrel[i]; i++) {
    if (wrel[i] == L'/') wrel[i] = L'\\';
  }
  wchar_t raw_dest[MAX_PATH], canon_base[MAX_PATH], dest[MAX_PATH];
  if (_snwprintf(raw_dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel) >= MAX_PATH) return 1;
  raw_dest[MAX_PATH - 1] = L'\0';
  DWORD bl = GetFullPathNameW(libs_dir, MAX_PATH, canon_base, NULL);
  DWORD dl = GetFullPathNameW(raw_dest, MAX_PATH, dest, NULL);
  if (bl == 0 || bl >= MAX_PATH || dl == 0 || dl >= MAX_PATH) return 1;
  if (_wcsnicmp(dest, canon_base, bl) != 0 || (dest[bl] != L'\\' && dest[bl] != L'\0')) return 1;
  if (file_exists_nonempty_w(dest)) return 1;
  return write_entire_file_w(dest, data, data_len);
}

static int extract_native_dll_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)idx;
  (void)total;
  const wchar_t* natives_dir = (const wchar_t*)user;
  size_t nlen = strlen(name);
  int is_dll = (nlen > 4 && _stricmp(name + nlen - 4, ".dll") == 0);
  int is_so = (nlen > 3 && _stricmp(name + nlen - 3, ".so") == 0);
  if (!is_dll && !is_so) return 1;

  const char* base = strrchr(name, '/');
  base = base ? base + 1 : name;
  if (!base[0]) return 1;

  wchar_t wbase[256];
  if (!utf8_to_wide(base, wbase, 256)) return 1;
  wchar_t dest[MAX_PATH];
  _snwprintf(dest, MAX_PATH, L"%ls\\%ls", natives_dir, wbase);
  dest[MAX_PATH - 1] = L'\0';
  return write_entire_file_w(dest, data, data_len);
}

static void clean_natives_dir_w(const wchar_t* natives_dir) {
  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*", natives_dir);
  pattern[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(pattern, &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
    wchar_t full[MAX_PATH];
    _snwprintf(full, MAX_PATH, L"%ls\\%ls", natives_dir, fd.cFileName);
    full[MAX_PATH - 1] = L'\0';
    DeleteFileW(full);
  } while (FindNextFileW(h, &fd));
  FindClose(h);
}

static void extract_native_jar_dlls(const wchar_t* jar_path, const wchar_t* natives_dir) {
  size_t len = 0;
  uint8_t* buf = read_entire_file_w(jar_path, &len);
  if (!buf) return;
  pan_zip_extract_memory(buf, len, extract_native_dll_cb, (void*)natives_dir);
  free(buf);
}

static int find_javaw_recursive(const wchar_t* dir, wchar_t* out_path, size_t cap) {
  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*", dir);
  pattern[MAX_PATH - 1] = L'\0';

  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(pattern, &fd);
  if (h == INVALID_HANDLE_VALUE) return 0;

  int found = 0;
  do {
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    wchar_t full[MAX_PATH];
    _snwprintf(full, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
    full[MAX_PATH - 1] = L'\0';
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      if (find_javaw_recursive(full, out_path, cap)) {
        found = 1;
        break;
      }
    } else if (_wcsicmp(fd.cFileName, L"javaw.exe") == 0) {
      wcsncpy(out_path, full, cap - 1);
      out_path[cap - 1] = L'\0';
      found = 1;
      break;
    }
  } while (FindNextFileW(h, &fd));

  FindClose(h);
  return found;
}

static int parse_java_major_from_text(const char* txt) {
  if (!txt) return 0;
  const char* p = strstr(txt, "version \"");
  if (!p) return 0;
  p += 9;
  int first = atoi(p);
  if (first == 1) {
    const char* dot = strchr(p, '.');
    if (dot) return atoi(dot + 1);
  }
  return first;
}

static int probe_java_major(const wchar_t* exe_path) {
  if (!exe_path || !file_exists_nonempty_w(exe_path)) return 0;
  wchar_t probe_exe[MAX_PATH];
  wcsncpy(probe_exe, exe_path, MAX_PATH - 1);
  probe_exe[MAX_PATH - 1] = L'\0';
  size_t len = wcslen(probe_exe);
  if (len >= 9 && _wcsicmp(probe_exe + len - 9, L"javaw.exe") == 0) {
    wchar_t java_sibling[MAX_PATH];
    wcsncpy(java_sibling, probe_exe, MAX_PATH - 1);
    java_sibling[MAX_PATH - 1] = L'\0';
    wcscpy(java_sibling + len - 9, L"java.exe");
    if (file_exists_nonempty_w(java_sibling)) {
      wcscpy(probe_exe, java_sibling);
    }
  }

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE hRead = NULL, hWrite = NULL;
  if (!CreatePipe(&hRead, &hWrite, &sa, 0)) return 0;
  SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdOutput = hWrite;
  si.hStdError = hWrite;
  si.hStdInput = INVALID_HANDLE_VALUE;

  wchar_t cmd[MAX_PATH + 32];
  _snwprintf(cmd, MAX_PATH + 32, L"\"%ls\" -version", probe_exe);
  cmd[MAX_PATH + 31] = L'\0';

  int major = 0;
  if (CreateProcessW(probe_exe, cmd, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
    CloseHandle(hWrite);
    hWrite = INVALID_HANDLE_VALUE;
    char out[2048];
    DWORD total = 0, rd = 0;
    WaitForSingleObject(pi.hProcess, 3000);
    while (total + 1 < sizeof(out) && ReadFile(hRead, out + total, (DWORD)(sizeof(out) - 1 - total), &rd, NULL) && rd > 0) {
      total += rd;
    }
    out[total] = '\0';
    major = parse_java_major_from_text(out);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
  if (hWrite != INVALID_HANDLE_VALUE && hWrite != NULL) CloseHandle(hWrite);
  if (hRead != NULL) CloseHandle(hRead);
  return major;
}

static int java_matches_req(int major, int req_major) {
  if (major <= 0) return 0;
  if (req_major >= 25) return major >= req_major;
  return major == req_major;
}

static void javaw_to_java_exe(const wchar_t* javaw_path, wchar_t* out_java, size_t cap) {
  wcsncpy(out_java, javaw_path, cap - 1);
  out_java[cap - 1] = L'\0';
  size_t len = wcslen(out_java);
  if (len >= 9 && _wcsicmp(out_java + len - 9, L"javaw.exe") == 0) {
    wchar_t cand[MAX_PATH];
    wcsncpy(cand, out_java, MAX_PATH - 1);
    cand[MAX_PATH - 1] = L'\0';
    wcscpy(cand + len - 9, L"java.exe");
    if (file_exists_nonempty_w(cand)) {
      wcsncpy(out_java, cand, cap - 1);
      out_java[cap - 1] = L'\0';
    }
  }
}

static int find_matching_javaw_in_tree(const wchar_t* dir, int req_major, int depth, wchar_t* out_path, size_t cap) {
  if (!dir || !dir[0] || depth > 4) return 0;
  wchar_t direct[MAX_PATH];
  _snwprintf(direct, MAX_PATH, L"%ls\\bin\\javaw.exe", dir);
  direct[MAX_PATH - 1] = L'\0';
  if (file_exists_nonempty_w(direct)) {
    int m = probe_java_major(direct);
    if (java_matches_req(m, req_major)) {
      wcsncpy(out_path, direct, cap - 1);
      out_path[cap - 1] = L'\0';
      return 1;
    }
  }
  _snwprintf(direct, MAX_PATH, L"%ls\\javaw.exe", dir);
  direct[MAX_PATH - 1] = L'\0';
  if (file_exists_nonempty_w(direct)) {
    int m = probe_java_major(direct);
    if (java_matches_req(m, req_major)) {
      wcsncpy(out_path, direct, cap - 1);
      out_path[cap - 1] = L'\0';
      return 1;
    }
  }

  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*", dir);
  pattern[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(pattern, &fd);
  if (h == INVALID_HANDLE_VALUE) return 0;
  int found = 0;
  do {
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    wchar_t sub[MAX_PATH];
    _snwprintf(sub, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
    sub[MAX_PATH - 1] = L'\0';
    if (find_matching_javaw_in_tree(sub, req_major, depth + 1, out_path, cap)) {
      found = 1;
      break;
    }
  } while (FindNextFileW(h, &fd));
  FindClose(h);
  return found;
}

static int find_system_javaw(int req_major, const char* custom_path_utf8, wchar_t* out_path, size_t cap) {
  if (custom_path_utf8 && custom_path_utf8[0]) {
    wchar_t wcustom[MAX_PATH];
    if (utf8_to_wide(custom_path_utf8, wcustom, MAX_PATH) && file_exists_nonempty_w(wcustom)) {
      int m = probe_java_major(wcustom);
      if (java_matches_req(m, req_major)) {
        wcsncpy(out_path, wcustom, cap - 1);
        out_path[cap - 1] = L'\0';
        return 1;
      }
    }
  }

  if (g_mc.base_dir[0]) {
    wchar_t pan_rt[MAX_PATH];
    _snwprintf(pan_rt, MAX_PATH, L"%ls\\runtime", g_mc.base_dir);
    pan_rt[MAX_PATH - 1] = L'\0';
    if (find_matching_javaw_in_tree(pan_rt, req_major, 0, out_path, cap)) return 1;
  }

  wchar_t env_val[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"JAVA_HOME", env_val, MAX_PATH) > 0) {
    if (find_matching_javaw_in_tree(env_val, req_major, 0, out_path, cap)) return 1;
  }

  const wchar_t* roots[2] = {NULL, NULL};
  wchar_t pf[MAX_PATH] = {0}, pf86[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"ProgramFiles", pf, MAX_PATH) > 0) roots[0] = pf;
  if (GetEnvironmentVariableW(L"ProgramFiles(x86)", pf86, MAX_PATH) > 0) roots[1] = pf86;

  static const wchar_t* VENDORS[] = {
    L"Eclipse Adoptium",
    L"Java",
    L"Microsoft",
    L"Zulu",
    L"BellSoft",
    L"Amazon Corretto",
    L"SapMachine",
    NULL
  };
  for (int r = 0; r < 2; r++) {
    if (!roots[r]) continue;
    for (int v = 0; VENDORS[v]; v++) {
      wchar_t vdir[MAX_PATH];
      _snwprintf(vdir, MAX_PATH, L"%ls\\%ls", roots[r], VENDORS[v]);
      vdir[MAX_PATH - 1] = L'\0';
      if (find_matching_javaw_in_tree(vdir, req_major, 0, out_path, cap)) return 1;
    }
  }

  wchar_t localapp[MAX_PATH] = {0}, appdata[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"LOCALAPPDATA", localapp, MAX_PATH) > 0) {
    wchar_t ad_dir[MAX_PATH];
    _snwprintf(ad_dir, MAX_PATH, L"%ls\\Programs\\Eclipse Adoptium", localapp);
    ad_dir[MAX_PATH - 1] = L'\0';
    if (find_matching_javaw_in_tree(ad_dir, req_major, 0, out_path, cap)) return 1;
  }
  if (GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH) > 0) {
    wchar_t mc_rt[MAX_PATH];
    _snwprintf(mc_rt, MAX_PATH, L"%ls\\.minecraft\\runtime", appdata);
    mc_rt[MAX_PATH - 1] = L'\0';
    if (find_matching_javaw_in_tree(mc_rt, req_major, 0, out_path, cap)) return 1;
  }

  wchar_t path_hit[MAX_PATH] = {0};
  if (SearchPathW(NULL, L"javaw.exe", NULL, MAX_PATH, path_hit, NULL) > 0) {
    int m = probe_java_major(path_hit);
    if (java_matches_req(m, req_major)) {
      wcsncpy(out_path, path_hit, cap - 1);
      out_path[cap - 1] = L'\0';
      return 1;
    }
  }
  return 0;
}

typedef struct {
  int major;
  char source[32];
  wchar_t path[MAX_PATH];
} PanJavaEntry;

static void add_java_entry_if_new(PanJavaEntry* list, int* cnt, int max_cnt, const wchar_t* exe_path, const char* source) {
  if (!list || !cnt || *cnt >= max_cnt || !exe_path || !file_exists_nonempty_w(exe_path)) return;
  for (int i = 0; i < *cnt; i++) {
    if (_wcsicmp(list[i].path, exe_path) == 0) return;
  }
  int m = probe_java_major(exe_path);
  if (m <= 0) return;
  list[*cnt].major = m;
  strncpy(list[*cnt].source, source ? source : "system", sizeof(list[*cnt].source) - 1);
  list[*cnt].source[sizeof(list[*cnt].source) - 1] = '\0';
  wcsncpy(list[*cnt].path, exe_path, MAX_PATH - 1);
  list[*cnt].path[MAX_PATH - 1] = L'\0';
  (*cnt)++;
}

static void scan_java_tree_entries(const wchar_t* dir, const char* source, int depth, PanJavaEntry* list, int* cnt, int max_cnt) {
  if (!dir || !dir[0] || depth > 4 || *cnt >= max_cnt) return;
  wchar_t cand[MAX_PATH];
  _snwprintf(cand, MAX_PATH, L"%ls\\bin\\javaw.exe", dir);
  cand[MAX_PATH - 1] = L'\0';
  if (file_exists_nonempty_w(cand)) {
    add_java_entry_if_new(list, cnt, max_cnt, cand, source);
  }
  _snwprintf(cand, MAX_PATH, L"%ls\\javaw.exe", dir);
  cand[MAX_PATH - 1] = L'\0';
  if (file_exists_nonempty_w(cand)) {
    add_java_entry_if_new(list, cnt, max_cnt, cand, source);
  }
  wchar_t pattern[MAX_PATH];
  _snwprintf(pattern, MAX_PATH, L"%ls\\*", dir);
  pattern[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(pattern, &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (*cnt >= max_cnt) break;
    if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    wchar_t sub[MAX_PATH];
    _snwprintf(sub, MAX_PATH, L"%ls\\%ls", dir, fd.cFileName);
    sub[MAX_PATH - 1] = L'\0';
    scan_java_tree_entries(sub, source, depth + 1, list, cnt, max_cnt);
  } while (FindNextFileW(h, &fd));
  FindClose(h);
}

static int collect_java_entries_w(PanJavaEntry* list, int max_cnt) {
  int cnt = 0;
  if (g_mc.base_dir[0]) {
    wchar_t rt[MAX_PATH];
    _snwprintf(rt, MAX_PATH, L"%ls\\runtime", g_mc.base_dir);
    rt[MAX_PATH - 1] = L'\0';
    scan_java_tree_entries(rt, "managed", 0, list, &cnt, max_cnt);
  }
  wchar_t env_val[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"JAVA_HOME", env_val, MAX_PATH) > 0) {
    scan_java_tree_entries(env_val, "system", 0, list, &cnt, max_cnt);
  }
  const wchar_t* roots[2] = {NULL, NULL};
  wchar_t pf[MAX_PATH] = {0}, pf86[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"ProgramFiles", pf, MAX_PATH) > 0) roots[0] = pf;
  if (GetEnvironmentVariableW(L"ProgramFiles(x86)", pf86, MAX_PATH) > 0) roots[1] = pf86;
  static const wchar_t* VENDORS[] = {
    L"Eclipse Adoptium", L"Java", L"Microsoft", L"Zulu",
    L"BellSoft", L"Amazon Corretto", L"SapMachine", NULL
  };
  for (int r = 0; r < 2; r++) {
    if (!roots[r]) continue;
    for (int v = 0; VENDORS[v]; v++) {
      wchar_t vdir[MAX_PATH];
      _snwprintf(vdir, MAX_PATH, L"%ls\\%ls", roots[r], VENDORS[v]);
      vdir[MAX_PATH - 1] = L'\0';
      scan_java_tree_entries(vdir, "system", 0, list, &cnt, max_cnt);
    }
  }
  wchar_t localapp[MAX_PATH] = {0}, appdata[MAX_PATH] = {0};
  if (GetEnvironmentVariableW(L"LOCALAPPDATA", localapp, MAX_PATH) > 0) {
    wchar_t ad_dir[MAX_PATH];
    _snwprintf(ad_dir, MAX_PATH, L"%ls\\Programs\\Eclipse Adoptium", localapp);
    ad_dir[MAX_PATH - 1] = L'\0';
    scan_java_tree_entries(ad_dir, "system", 0, list, &cnt, max_cnt);
  }
  if (GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH) > 0) {
    wchar_t mc_rt[MAX_PATH];
    _snwprintf(mc_rt, MAX_PATH, L"%ls\\.minecraft\\runtime", appdata);
    mc_rt[MAX_PATH - 1] = L'\0';
    scan_java_tree_entries(mc_rt, "minecraft", 0, list, &cnt, max_cnt);
  }
  wchar_t path_hit[MAX_PATH] = {0};
  if (SearchPathW(NULL, L"javaw.exe", NULL, MAX_PATH, path_hit, NULL) > 0) {
    add_java_entry_if_new(list, &cnt, max_cnt, path_hit, "path");
  }
  return cnt;
}

static int required_java_for_mc_c(const char* mc_ver) {
  if (!mc_ver || !mc_ver[0]) return 21;
  if (g_mc.base_dir[0]) {
    wchar_t wv[64], mp[MAX_PATH];
    utf8_to_wide(mc_ver, wv, 64);
    _snwprintf(mp, MAX_PATH, L"%ls\\versions\\%ls\\%ls.json", g_mc.base_dir, wv, wv);
    mp[MAX_PATH - 1] = L'\0';
    size_t jlen = 0;
    uint8_t* jraw = read_entire_file_w(mp, &jlen);
    if (jraw) {
      PanJsonValue* mj = pan_json_parse((const char*)jraw, jlen);
      free(jraw);
      if (mj) {
        int jm = (int)pan_json_num(pan_json_get(pan_json_get(mj, "javaVersion"), "majorVersion"), 0);
        pan_json_free(mj);
        if (jm > 0) {
          return (jm >= 25) ? jm : (jm >= 21 ? 21 : (jm >= 17 ? 17 : 8));
        }
      }
    }
  }
  if (isdigit((unsigned char)mc_ver[0]) && isdigit((unsigned char)mc_ver[1])) {
    int first = (mc_ver[0] - '0') * 10 + (mc_ver[1] - '0');
    if (first >= 26 && (mc_ver[2] == '.' || mc_ver[2] == 'w' || mc_ver[2] == '\0')) return 25;
  }
  if (strncmp(mc_ver, "1.", 2) == 0) {
    int minor = atoi(mc_ver + 2);
    int patch = 0;
    const char* dot = strchr(mc_ver + 2, '.');
    if (dot) patch = atoi(dot + 1);
    if (minor >= 21 || (minor == 20 && patch >= 5)) return 21;
    if (minor >= 17) return 17;
    return 8;
  }
  return 21;
}

static int install_managed_java_w(
    HINTERNET hSession,
    int java_major,
    const wchar_t* runtime_dir,
    wchar_t* javaw_path,
    size_t cap,
    char* source_out,
    size_t src_cap,
    char* err_msg,
    size_t err_cap,
    int set_status) {
  if (!hSession || !runtime_dir || !javaw_path) return 0;
  ensure_dir_w(runtime_dir);
  wchar_t jre_dir[MAX_PATH], jre_zip[MAX_PATH];
  _snwprintf(jre_dir, MAX_PATH, L"%ls\\jre%d", runtime_dir, java_major);
  jre_dir[MAX_PATH - 1] = L'\0';
  _snwprintf(jre_zip, MAX_PATH, L"%ls\\jre%d.zip", runtime_dir, java_major);
  jre_zip[MAX_PATH - 1] = L'\0';

  if (find_matching_javaw_in_tree(jre_dir, java_major, 0, javaw_path, cap)) {
    if (source_out && src_cap > 0) snprintf(source_out, src_cap, "managed");
    return 1;
  }

  delete_tree_w(jre_dir);
  DeleteFileW(jre_zip);

  char url_cands[4][512];
  const char* src_names[4] = {
    "adoptium-jre",
    "adoptium-jdk",
    "adoptium-assets",
    "azul-zulu"
  };
  int uc = 0;
  snprintf(url_cands[uc++], 512,
           "https://api.adoptium.net/v3/binary/latest/%d/ga/windows/x64/jre/hotspot/normal/eclipse",
           java_major);
  snprintf(url_cands[uc++], 512,
           "https://api.adoptium.net/v3/binary/latest/%d/ga/windows/x64/jdk/hotspot/normal/eclipse",
           java_major);
  url_cands[uc][0] = '\0';
  {
    char assets_api[256];
    snprintf(assets_api, sizeof(assets_api),
             "https://api.adoptium.net/v3/assets/latest/%d/ga?architecture=x64&image_type=jre&os=windows&vendor=eclipse",
             java_major);
    char tmp_e[128] = {0};
    PanJsonValue* arr = http_get_json(hSession, assets_api, tmp_e, sizeof(tmp_e));
    if (arr && arr->type == PAN_JSON_ARRAY && arr->u.arr.count > 0) {
      const char* dl = pan_json_str(
          pan_json_get(pan_json_get(pan_json_get(arr->u.arr.items[0], "binary"), "package"), "link"),
          NULL);
      if (dl && dl[0]) {
        snprintf(url_cands[uc++], 512, "%s", dl);
      }
    }
    pan_json_free(arr);
  }
  {
    char zulu_api[256];
    snprintf(zulu_api, sizeof(zulu_api),
             "https://api.azul.com/metadata/v1/zulu/packages/?java_version=%d&os=windows&arch=x86_64&archive_type=zip&java_package_type=jre&latest=true&release_status=ga",
             java_major);
    char tmp_e[128] = {0};
    PanJsonValue* arr = http_get_json(hSession, zulu_api, tmp_e, sizeof(tmp_e));
    if (arr && arr->type == PAN_JSON_ARRAY && arr->u.arr.count > 0) {
      const char* dl = pan_json_str(pan_json_get(arr->u.arr.items[0], "download_url"), NULL);
      if (dl && dl[0]) {
        snprintf(url_cands[uc++], 512, "%s", dl);
      }
    }
    pan_json_free(arr);
  }

  for (int i = 0; i < uc; i++) {
    if (!url_cands[i][0]) continue;
    if (set_status) {
      set_pan_statusf("downloading", 16, "Descargando Java %d automáticamente (%s)...", java_major, src_names[i]);
    }
    DeleteFileW(jre_zip);
    char dl_err[256] = {0};
    if (!http_download_file(hSession, url_cands[i], jre_zip, NULL, dl_err, sizeof(dl_err))) {
      DeleteFileW(jre_zip);
      if (err_msg && dl_err[0]) snprintf(err_msg, err_cap, "%s", dl_err);
      continue;
    }

    if (set_status) {
      set_pan_statusf("downloading", 24, "Extrayendo Java %d en tu PC...", java_major);
    }
    delete_tree_w(jre_dir);
    ensure_dir_w(jre_dir);
    size_t zlen = 0;
    uint8_t* zbuf = read_entire_file_w(jre_zip, &zlen);
    int ex_ok = (zbuf && zlen > 0 && extract_zip_strip_root_w(zbuf, zlen, jre_dir));
    free(zbuf);
    DeleteFileW(jre_zip);

    if (ex_ok && find_matching_javaw_in_tree(jre_dir, java_major, 0, javaw_path, cap)) {
      if (source_out && src_cap > 0) snprintf(source_out, src_cap, "%s", src_names[i]);
      return 1;
    }
    if (ex_ok && find_javaw_recursive(jre_dir, javaw_path, cap)) {
      if (source_out && src_cap > 0) snprintf(source_out, src_cap, "%s", src_names[i]);
      return 1;
    }
    delete_tree_w(jre_dir);
  }

  if (err_msg && !err_msg[0]) {
    snprintf(err_msg, err_cap, "No se pudo descargar o instalar Java %d automáticamente.", java_major);
  }
  return 0;
}

/* =========================================================================
 * Mojang Rules & Maven Coordinates
 * ========================================================================= */

static int test_mojang_rules(const PanJsonValue* rules) {
  if (!rules || rules->type != PAN_JSON_ARRAY || rules->u.arr.count == 0) return 1;
  int allowed = 0;
  for (size_t i = 0; i < rules->u.arr.count; i++) {
    const PanJsonValue* rule = rules->u.arr.items[i];
    if (pan_json_get(rule, "features")) continue;
    int os_match = 1;
    const PanJsonValue* os_obj = pan_json_get(rule, "os");
    if (os_obj && os_obj->type == PAN_JSON_OBJECT) {
      const char* os_name = pan_json_str(pan_json_get(os_obj, "name"), NULL);
      const char* os_arch = pan_json_str(pan_json_get(os_obj, "arch"), NULL);
      if (os_name && strcmp(os_name, "windows") != 0) os_match = 0;
      if (os_arch && strcmp(os_arch, "x86_64") != 0 && strcmp(os_arch, "amd64") != 0) os_match = 0;
    }
    if (os_match) {
      const char* action = pan_json_str(pan_json_get(rule, "action"), "");
      allowed = (strcmp(action, "allow") == 0);
    }
  }
  return allowed;
}

static void split_ga_key(const char* maven_name, char* out_ga, size_t cap) {
  const char* c1 = strchr(maven_name, ':');
  if (!c1) {
    strncpy(out_ga, maven_name, cap - 1);
    out_ga[cap - 1] = '\0';
    return;
  }
  const char* c2 = strchr(c1 + 1, ':');
  size_t ga_len = c2 ? (size_t)(c2 - maven_name) : strlen(maven_name);
  if (ga_len >= cap) ga_len = cap - 1;
  memcpy(out_ga, maven_name, ga_len);
  out_ga[ga_len] = '\0';
  if (c2) {
    const char* c3 = strchr(c2 + 1, ':');
    if (c3 && c3[1] && ga_len + 1 + strlen(c3) < cap) {
      out_ga[ga_len] = ':';
      strcpy(out_ga + ga_len + 1, c3 + 1);
    }
  }
}

static int maven_coord_to_rel_path(const char* coord, char* out, size_t cap) {
  char tmp[512];
  strncpy(tmp, coord, sizeof(tmp) - 1);
  tmp[sizeof(tmp) - 1] = '\0';
  const char* ext = "jar";
  char* at = strchr(tmp, '@');
  if (at) {
    *at++ = '\0';
    if (at[0]) ext = at;
  }
  char* p1 = strchr(tmp, ':');
  if (!p1) return 0;
  *p1++ = '\0';
  char* p2 = strchr(p1, ':');
  if (!p2) return 0;
  *p2++ = '\0';
  char* p3 = strchr(p2, ':');
  char* cls = NULL;
  if (p3) {
    *p3++ = '\0';
    cls = p3;
  }
  for (char* g = tmp; *g; g++) {
    if (*g == '.') *g = '/';
  }
  if (cls && cls[0]) {
    _snprintf(out, cap, "%s/%s/%s/%s-%s-%s.%s", tmp, p1, p2, p1, p2, cls, ext);
  } else {
    _snprintf(out, cap, "%s/%s/%s/%s-%s.%s", tmp, p1, p2, p1, p2, ext);
  }
  out[cap - 1] = '\0';
  return 1;
}

/* =========================================================================
 * Parallel Asset / Library Download Workers
 * ========================================================================= */

typedef struct {
  char url[1024];
  wchar_t dest[MAX_PATH];
  char sha1[48];
  int is_native_jar;
  int copy_mc_local;
  wchar_t mc_local_src[MAX_PATH];
} PanDlTask;

typedef struct {
  PanDlTask* tasks;
  size_t count;
  volatile LONG next_idx;
  volatile LONG done_cnt;
  const wchar_t* natives_dir;
  int base_pct;
  int span_pct;
  const char* label;
  int fatal_on_fail;
  volatile LONG failed_flag;
  char fail_msg[512];
} PanDlPool;

static DWORD WINAPI dl_pool_worker(LPVOID param) {
  PanDlPool* pool = (PanDlPool*)param;
  HINTERNET hSess = create_winhttp_session();
  if (!hSess) {
    if (pool->fatal_on_fail && InterlockedCompareExchange(&pool->failed_flag, 1, 0) == 0) {
      _snprintf(pool->fail_msg, sizeof(pool->fail_msg), "No se pudo inicializar WinHTTP");
    }
    return 1;
  }

  for (;;) {
    LONG idx = InterlockedIncrement(&pool->next_idx) - 1;
    if (idx < 0 || (size_t)idx >= pool->count) break;
    if (pool->failed_flag && pool->fatal_on_fail) break;

    PanDlTask* t = &pool->tasks[idx];
    if (t->copy_mc_local) {
      ensure_parent_dir_w(t->dest);
      if (CopyFileW(t->mc_local_src, t->dest, FALSE)) {
        InterlockedIncrement(&pool->done_cnt);
        continue;
      }
    }

    char err[512] = {0};
    if (!http_download_file(hSess, t->url, t->dest, t->sha1, err, sizeof(err))) {
      if (pool->fatal_on_fail && InterlockedCompareExchange(&pool->failed_flag, 1, 0) == 0) {
        strncpy(pool->fail_msg, err, sizeof(pool->fail_msg) - 1);
      }
    } else if (t->is_native_jar && pool->natives_dir) {
      extract_native_jar_dlls(t->dest, pool->natives_dir);
    }

    LONG done = InterlockedIncrement(&pool->done_cnt);
    if (pool->count > 0 && (done % 40 == 0 || (size_t)done == pool->count)) {
      int pct = pool->base_pct + (int)(((double)done / (double)pool->count) * pool->span_pct);
      set_pan_statusf("downloading", pct, "%s: %ld / %llu...", pool->label, done, (unsigned long long)pool->count);
    }
  }

  WinHttpCloseHandle(hSess);
  return 0;
}

static int run_dl_pool(PanDlPool* pool, int num_threads) {
  if (pool->count == 0) return 1;
  int n = (int)pool->count < num_threads ? (int)pool->count : num_threads;
  if (n < 1) n = 1;
  if (n > 8) n = 8;

  HANDLE threads[8];
  for (int i = 0; i < n; i++) {
    threads[i] = CreateThread(NULL, 0, dl_pool_worker, pool, 0, NULL);
  }
  WaitForMultipleObjects((DWORD)n, threads, TRUE, INFINITE);
  for (int i = 0; i < n; i++) {
    if (threads[i]) CloseHandle(threads[i]);
  }
  return !(pool->fatal_on_fail && pool->failed_flag);
}

/* =========================================================================
 * Command Line / String Replacement / Log Tail
 * ========================================================================= */

static void str_replace_all(const char* src, const char* needle, const char* rep, char* out, size_t cap) {
  size_t nlen = strlen(needle);
  size_t rlen = strlen(rep);
  size_t j = 0;
  for (size_t i = 0; src[i] && j + 1 < cap;) {
    if (nlen > 0 && strncmp(src + i, needle, nlen) == 0) {
      if (j + rlen + 1 >= cap) break;
      memcpy(out + j, rep, rlen);
      j += rlen;
      i += nlen;
    } else {
      out[j++] = src[i++];
    }
  }
  out[j] = '\0';
}

static void read_log_tail_safe(const wchar_t* path, char* out, size_t cap) {
  if (!out || cap == 0) return;
  out[0] = '\0';
  size_t len = 0;
  uint8_t* raw = read_entire_file_w(path, &len);
  if (!raw || len == 0) {
    free(raw);
    return;
  }
  size_t start = len > 1400 ? len - 1400 : 0;
  size_t j = 0;
  for (size_t i = start; i < len && j + 2 < cap; i++) {
    char c = (char)raw[i];
    if (c == '\r') continue;
    if (c == '\n') c = ' ';
    out[j++] = c;
  }
  out[j] = '\0';
  free(raw);
}

static void read_log_head_safe(const wchar_t* path, char* out, size_t cap) {
  if (!out || cap == 0) return;
  out[0] = '\0';
  size_t len = 0;
  uint8_t* raw = read_entire_file_w(path, &len);
  if (!raw || len == 0) {
    free(raw);
    return;
  }
  size_t lim = len > 1400 ? 1400 : len;
  size_t j = 0;
  for (size_t i = 0; i < lim && j + 2 < cap; i++) {
    char c = (char)raw[i];
    if (c == '\r') continue;
    if (c == '\n') c = ' ';
    out[j++] = c;
  }
  out[j] = '\0';
  free(raw);
}

static int find_newest_file_w(const wchar_t* dir, const wchar_t* glob_pat, wchar_t* out_path, size_t cap) {
  wchar_t search[MAX_PATH];
  _snwprintf(search, MAX_PATH, L"%ls\\%ls", dir, glob_pat);
  search[MAX_PATH - 1] = L'\0';
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW(search, &fd);
  if (h == INVALID_HANDLE_VALUE) return 0;
  FILETIME best_ft = {0, 0};
  int found = 0;
  do {
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
    if (!found || CompareFileTime(&fd.ftLastWriteTime, &best_ft) > 0) {
      best_ft = fd.ftLastWriteTime;
      _snwprintf(out_path, cap, L"%ls\\%ls", dir, fd.cFileName);
      out_path[cap - 1] = L'\0';
      found = 1;
    }
  } while (FindNextFileW(h, &fd));
  FindClose(h);
  return found;
}

static void find_crash_tail_w(
    const wchar_t* instance_dir,
    const wchar_t* err_log,
    const wchar_t* out_log,
    char* out,
    size_t cap) {
  if (!out || cap == 0) return;
  out[0] = '\0';
  wchar_t newest[MAX_PATH];
  wchar_t cr_dir[MAX_PATH];
  _snwprintf(cr_dir, MAX_PATH, L"%ls\\crash-reports", instance_dir);
  if (find_newest_file_w(instance_dir, L"hs_err_pid*.log", newest, MAX_PATH)) {
    read_log_head_safe(newest, out, cap);
    if (out[0]) return;
  }
  if (find_newest_file_w(cr_dir, L"crash-*.txt", newest, MAX_PATH)) {
    read_log_head_safe(newest, out, cap);
    if (out[0]) return;
  }
  read_log_tail_safe(err_log, out, cap);
  if (out[0]) return;
  {
    wchar_t mc_log[MAX_PATH];
    _snwprintf(mc_log, MAX_PATH, L"%ls\\logs\\latest.log", instance_dir);
    read_log_tail_safe(mc_log, out, cap);
    if (out[0]) return;
  }
  read_log_tail_safe(out_log, out, cap);
}

static void merge_options_txt_w(const wchar_t* opt_path, const char* new_txt) {
  if (!new_txt || !new_txt[0]) return;
  size_t ex_len = 0;
  uint8_t* ex_raw = read_entire_file_w(opt_path, &ex_len);
  if (!ex_raw || ex_len == 0) {
    free(ex_raw);
    write_entire_file_w(opt_path, new_txt, strlen(new_txt));
    return;
  }

  PanStrList lines = {0};
  {
    char* ex_str = (char*)malloc(ex_len + 1);
    if (!ex_str) {
      free(ex_raw);
      return;
    }
    memcpy(ex_str, ex_raw, ex_len);
    ex_str[ex_len] = '\0';
    free(ex_raw);
    char* cur = ex_str;
    while (*cur) {
      char* nl = strchr(cur, '\n');
      if (nl) *nl = '\0';
      size_t ll = strlen(cur);
      while (ll > 0 && cur[ll - 1] == '\r') cur[--ll] = '\0';
      if (cur[0]) strlist_add(&lines, cur);
      if (!nl) break;
      cur = nl + 1;
    }
    free(ex_str);
  }

  {
    char* nw = xstrdup(new_txt);
    if (nw) {
      char* cur = nw;
      while (*cur) {
        char* nl = strchr(cur, '\n');
        if (nl) *nl = '\0';
        size_t ll = strlen(cur);
        while (ll > 0 && cur[ll - 1] == '\r') cur[--ll] = '\0';
        if (cur[0] && cur[0] != '#') {
          char* colon = strchr(cur, ':');
          if (colon && colon > cur) {
            size_t klen = (size_t)(colon - cur);
            int first_idx = -1;
            for (size_t i = lines.count; i-- > 0;) {
              if (strncmp(lines.items[i], cur, klen) == 0 && lines.items[i][klen] == ':') {
                free(lines.items[i]);
                for (size_t j = i; j + 1 < lines.count; j++) {
                  lines.items[j] = lines.items[j + 1];
                }
                lines.count--;
                first_idx = (int)i;
              }
            }
            if (first_idx >= 0) {
              strlist_add(&lines, cur);
              char* added = lines.items[lines.count - 1];
              for (size_t j = lines.count - 1; j > (size_t)first_idx; j--) {
                lines.items[j] = lines.items[j - 1];
              }
              lines.items[first_idx] = added;
            } else {
              strlist_add(&lines, cur);
            }
          }
        }
        if (!nl) break;
        cur = nl + 1;
      }
      free(nw);
    }
  }

  size_t total = 1;
  for (size_t i = 0; i < lines.count; i++) {
    total += strlen(lines.items[i]) + 1;
  }
  char* merged = (char*)malloc(total + 1);
  if (merged) {
    size_t pos = 0;
    for (size_t i = 0; i < lines.count; i++) {
      size_t ll = strlen(lines.items[i]);
      memcpy(merged + pos, lines.items[i], ll);
      pos += ll;
      merged[pos++] = '\n';
    }
    merged[pos] = '\0';
    write_entire_file_w(opt_path, merged, pos);
    free(merged);
  }
  strlist_free(&lines);
}

static void merge_resource_packs_w(const wchar_t* opt_path, const PanJsonValue* arr, const PanJsonValue* incompat_arr, const char* mc_ver) {
  if (!arr || arr->type != PAN_JSON_ARRAY) return;
  int legacy = is_legacy_pack_mc_version_a(mc_ver);

  size_t rp_cap = 8192;
  char* rp_line = (char*)malloc(rp_cap);
  char* inc_line = (char*)malloc(rp_cap);
  if (!rp_line || !inc_line) {
    free(rp_line);
    free(inc_line);
    return;
  }
  size_t pos = 0;
  pos += (size_t)_snprintf(rp_line + pos, rp_cap - pos, "resourcePacks:[%s", legacy ? "" : "\"vanilla\"");
  int entry_cnt = legacy ? 0 : 1;

  for (size_t i = 0; i < arr->u.arr.count; i++) {
    const char* raw_fn = pan_json_str(arr->u.arr.items[i], NULL);
    if (!raw_fn || !raw_fn[0]) continue;
    if (strstr(raw_fn, "..") || strchr(raw_fn, '/') || strchr(raw_fn, '\\') ||
        strchr(raw_fn, '"') || strchr(raw_fn, '\n') || strchr(raw_fn, '\r')) {
      continue;
    }
    char entry_buf[540];
    if (legacy) _snprintf(entry_buf, sizeof(entry_buf), "\"%s\"", raw_fn);
    else _snprintf(entry_buf, sizeof(entry_buf), "\"file/%s\"", raw_fn);
    entry_buf[sizeof(entry_buf) - 1] = '\0';
    size_t elen = strlen(entry_buf);
    if (pos + elen + 16 < rp_cap) {
      if (entry_cnt > 0) rp_line[pos++] = ',';
      memcpy(rp_line + pos, entry_buf, elen);
      pos += elen;
      entry_cnt++;
    }
  }
  rp_line[pos++] = ']';
  rp_line[pos] = '\0';

  size_t inc_pos = 0;
  inc_pos += (size_t)_snprintf(inc_line + inc_pos, rp_cap - inc_pos, "incompatibleResourcePacks:[");
  int inc_cnt = 0;
  if (!legacy && incompat_arr && incompat_arr->type == PAN_JSON_ARRAY) {
    for (size_t i = 0; i < incompat_arr->u.arr.count; i++) {
      const char* raw_fn = pan_json_str(incompat_arr->u.arr.items[i], NULL);
      if (!raw_fn || !raw_fn[0]) continue;
      if (strstr(raw_fn, "..") || strchr(raw_fn, '/') || strchr(raw_fn, '\\') ||
          strchr(raw_fn, '"') || strchr(raw_fn, '\n') || strchr(raw_fn, '\r')) {
        continue;
      }
      char entry_buf[540];
      _snprintf(entry_buf, sizeof(entry_buf), "\"file/%s\"", raw_fn);
      entry_buf[sizeof(entry_buf) - 1] = '\0';
      size_t elen = strlen(entry_buf);
      if (inc_pos + elen + 16 < rp_cap) {
        if (inc_cnt > 0) inc_line[inc_pos++] = ',';
        memcpy(inc_line + inc_pos, entry_buf, elen);
        inc_pos += elen;
        inc_cnt++;
      }
    }
  }
  inc_line[inc_pos++] = ']';
  inc_line[inc_pos] = '\0';

  PanStrList lines = {0};
  size_t ex_len = 0;
  uint8_t* ex_raw = read_entire_file_w(opt_path, &ex_len);
  int replaced = 0;
  int has_incompat = 0;
  if (ex_raw && ex_len > 0) {
    char* ex_str = (char*)malloc(ex_len + 1);
    if (ex_str) {
      memcpy(ex_str, ex_raw, ex_len);
      ex_str[ex_len] = '\0';
      char* cur = ex_str;
      while (*cur) {
        char* nl = strchr(cur, '\n');
        if (nl) *nl = '\0';
        size_t ll = strlen(cur);
        while (ll > 0 && cur[ll - 1] == '\r') cur[--ll] = '\0';
        if (strncmp(cur, "resourcePacks:", 14) == 0) {
          if (!replaced) {
            strlist_add(&lines, rp_line);
            replaced = 1;
          }
        } else if (strncmp(cur, "incompatibleResourcePacks:", 26) == 0) {
          if (!has_incompat) {
            strlist_add(&lines, inc_line);
            has_incompat = 1;
          }
        } else if (cur[0]) {
          strlist_add(&lines, cur);
        }
        if (!nl) break;
        cur = nl + 1;
      }
      free(ex_str);
    }
  }
  free(ex_raw);
  if (!replaced) strlist_add(&lines, rp_line);
  if (!has_incompat) strlist_add(&lines, inc_line);
  free(rp_line);
  free(inc_line);

  size_t total = 1;
  for (size_t i = 0; i < lines.count; i++) total += strlen(lines.items[i]) + 1;
  char* merged = (char*)malloc(total + 1);
  if (merged) {
    size_t out_p = 0;
    for (size_t i = 0; i < lines.count; i++) {
      size_t ll = strlen(lines.items[i]);
      memcpy(merged + out_p, lines.items[i], ll);
      out_p += ll;
      merged[out_p++] = '\n';
    }
    merged[out_p] = '\0';
    write_entire_file_w(opt_path, merged, out_p);
    free(merged);
  }
  strlist_free(&lines);
}

static char* build_quoted_argfile(const PanStrList* args) {
  size_t cap = 16384;
  size_t len = 0;
  char* buf = (char*)malloc(cap);
  if (!buf) return NULL;

  for (size_t i = 0; i < args->count; i++) {
    const char* a = args->items[i];
    size_t alen = strlen(a);
    int needs_q = (strchr(a, ' ') != NULL || strchr(a, '\\') != NULL || strchr(a, '"') != NULL || alen == 0);
    size_t need = alen * 2 + 8;
    if (len + need >= cap) {
      while (len + need >= cap) cap *= 2;
      char* nb = (char*)realloc(buf, cap);
      if (!nb) {
        free(buf);
        return NULL;
      }
      buf = nb;
    }
    if (needs_q) {
      buf[len++] = '"';
      for (size_t k = 0; k < alen; k++) {
        if (a[k] == '\\' || a[k] == '"') buf[len++] = '\\';
        buf[len++] = a[k];
      }
      buf[len++] = '"';
    } else {
      memcpy(buf + len, a, alen);
      len += alen;
    }
    buf[len++] = '\n';
  }
  buf[len] = '\0';
  return buf;
}

static char* build_win32_cmdline(const wchar_t* exe_path, const PanStrList* args) {
  char exe_utf8[MAX_PATH * 3];
  wide_to_utf8(exe_path, exe_utf8, sizeof(exe_utf8));

  size_t cap = 16384;
  size_t len = 0;
  char* buf = (char*)malloc(cap);
  if (!buf) return NULL;

  len += (size_t)_snprintf(buf + len, cap - len, "\"%s\"", exe_utf8);
  for (size_t i = 0; i < args->count; i++) {
    const char* a = args->items[i];
    size_t alen = strlen(a);
    int needs_q = (strchr(a, ' ') != NULL || strchr(a, '"') != NULL || alen == 0);
    if (len + alen * 2 + 8 >= cap) {
      while (len + alen * 2 + 8 >= cap) cap *= 2;
      char* nb = (char*)realloc(buf, cap);
      if (!nb) {
        free(buf);
        return NULL;
      }
      buf = nb;
    }
    buf[len++] = ' ';
    if (needs_q) {
      buf[len++] = '"';
      for (size_t k = 0; k < alen; k++) {
        if (a[k] == '"') buf[len++] = '\\';
        buf[len++] = a[k];
      }
      buf[len++] = '"';
    } else {
      memcpy(buf + len, a, alen);
      len += alen;
    }
  }
  buf[len] = '\0';
  return buf;
}

/* =========================================================================
 * Main Minecraft Launcher Thread
 * ========================================================================= */

static const struct {
  const char* mod_id;
  const char* slug;
} MODRINTH_SLUGS[] = {
  {"fabric-api", "P7dR8mSH"},
  {"sodium", "AANobbMI"},
  {"sodium-extra", "PtjYWJkn"},
  {"reeses-sodium-options", "Bh37bMuy"},
  {"lithium", "gvQqBUqZ"},
  {"immediatelyfast", "5ZwdcRci"},
  {"ferritecore", "uXXizFIs"},
  {"entityculling", "NNAgCjsB"},
  {"modernfix", "nmDcB62a"},
  {"moreculling", "51shyZVL"},
  {"krypton", "fQEb0iXm"},
  {"badoptimizations", "g96Z4WVZ"},
  {"noisium", "hasdd01q"},
  {"threadtweak", "vSEH1ERy"},
  {"dynamic-fps", "LQ3K71Q1"},
  {"scalablelux", "UMxybHE8"},
  {"c2me", "VSNURh3q"},
  {"nvidium", "SfMw2IZN"},
  {"vulkanmod", "JYQHzJyQ"},
  {NULL, NULL}
};

static const char* map_mod_slug(const char* mod_id) {
  for (int i = 0; MODRINTH_SLUGS[i].mod_id; i++) {
    if (strcmp(MODRINTH_SLUGS[i].mod_id, mod_id) == 0) return MODRINTH_SLUGS[i].slug;
  }
  return NULL;
}

static int is_incompatible_win64_coord(const char* lname) {
  if (!lname) return 1;
  if (strstr(lname, ":natives-windows-arm64") || strstr(lname, ":natives-windows-x86") ||
      strstr(lname, ":natives-linux") || strstr(lname, ":natives-macos") ||
      strstr(lname, ":natives-osx") || strstr(lname, "-aarch_64") ||
      strstr(lname, "-linux-x86_64") || strstr(lname, "-osx-x86_64") ||
      strstr(lname, "-macos-arm64")) {
    return 1;
  }
  return 0;
}

static const char* canonical_modrinth_id(const char* key) {
  if (!key) return "";
  if (strcmp(key, "fabric-api") == 0 || strcmp(key, "P7dR8mSH") == 0) return "P7dR8mSH";
  if (strcmp(key, "sodium") == 0 || strcmp(key, "AANobbMI") == 0) return "AANobbMI";
  if (strcmp(key, "sodium-extra") == 0 || strcmp(key, "PtjYWJkn") == 0) return "PtjYWJkn";
  if (strcmp(key, "reeses-sodium-options") == 0 || strcmp(key, "Bh37bMuy") == 0) return "Bh37bMuy";
  if (strcmp(key, "lithium") == 0 || strcmp(key, "gvQqBUqZ") == 0) return "gvQqBUqZ";
  if (strcmp(key, "ferrite-core") == 0 || strcmp(key, "ferritecore") == 0 || strcmp(key, "uXXizFIs") == 0) return "uXXizFIs";
  if (strcmp(key, "entityculling") == 0 || strcmp(key, "NNAgCjsB") == 0) return "NNAgCjsB";
  if (strcmp(key, "immediatelyfast") == 0 || strcmp(key, "5ZwdcRci") == 0) return "5ZwdcRci";
  if (strcmp(key, "moreculling") == 0 || strcmp(key, "51shyZVL") == 0) return "51shyZVL";
  if (strcmp(key, "modernfix") == 0 || strcmp(key, "nmDcB62a") == 0) return "nmDcB62a";
  if (strcmp(key, "krypton") == 0 || strcmp(key, "fQEb0iXm") == 0) return "fQEb0iXm";
  if (strcmp(key, "badoptimizations") == 0 || strcmp(key, "g96Z4WVZ") == 0) return "g96Z4WVZ";
  if (strcmp(key, "noisium") == 0 || strcmp(key, "hasdd01q") == 0) return "hasdd01q";
  if (strcmp(key, "threadtweak") == 0 || strcmp(key, "vSEH1ERy") == 0) return "vSEH1ERy";
  if (strcmp(key, "dynamic-fps") == 0 || strcmp(key, "LQ3K71Q1") == 0) return "LQ3K71Q1";
  if (strcmp(key, "scalablelux") == 0 || strcmp(key, "UMxybHE8") == 0) return "UMxybHE8";
  if (strcmp(key, "c2me-fabric") == 0 || strcmp(key, "c2me") == 0 || strcmp(key, "VSNURh3q") == 0) return "VSNURh3q";
  if (strcmp(key, "nvidium") == 0 || strcmp(key, "SfMw2IZN") == 0) return "SfMw2IZN";
  if (strcmp(key, "vulkanmod") == 0 || strcmp(key, "JYQHzJyQ") == 0) return "JYQHzJyQ";
  if (strcmp(key, "cloth-config") == 0 || strcmp(key, "9s6osm5g") == 0) return "9s6osm5g";
  if (strcmp(key, "architectury") == 0 || strcmp(key, "lhGA9TYQ") == 0) return "lhGA9TYQ";
  if (strcmp(key, "yet-another-config-lib") == 0 || strcmp(key, "yacl") == 0 || strcmp(key, "1eAoo2KR") == 0) return "1eAoo2KR";
  if (strcmp(key, "embeddium") == 0 || strcmp(key, "sk9rgfiA") == 0) return "sk9rgfiA";
  if (strcmp(key, "rubidium") == 0 || strcmp(key, "4ZqxOvjD") == 0) return "4ZqxOvjD";
  if (strcmp(key, "rubidium-extra") == 0 || strcmp(key, "embeddium-extra") == 0 || strcmp(key, "oY2B1pjg") == 0) return "oY2B1pjg";
  if (strcmp(key, "textrues-embeddium-options") == 0 || strcmp(key, "S1tndFDa") == 0) return "S1tndFDa";
  return key;
}

static void parse_semver_tuple_c(const char* v, int out[4], int* is_pre) {
  out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0;
  if (is_pre) *is_pre = 0;
  if (!v) return;
  int idx = 0;
  const char* p = v;
  while (*p && *p != '+') {
    if (*p == '-') {
      if (is_pre) *is_pre = 1;
      break;
    }
    if (isdigit((unsigned char)*p) && idx < 4) {
      out[idx] = out[idx] * 10 + (*p - '0');
    } else if (*p == '.' && idx < 4) {
      idx++;
    }
    p++;
  }
}

static int compare_semver_desc_c(const char* a, const char* b) {
  int ta[4], tb[4], pa = 0, pb = 0;
  parse_semver_tuple_c(a, ta, &pa);
  parse_semver_tuple_c(b, tb, &pb);
  for (int i = 0; i < 4; i++) {
    if (tb[i] != ta[i]) return (tb[i] > ta[i]) ? 1 : -1;
  }
  if (pa != pb) return pa ? 1 : -1;
  return strcmp(b ? b : "", a ? a : "");
}

static int cmp_cstr_semver_desc(const void* a, const void* b) {
  const char* sa = *(const char* const*)a;
  const char* sb = *(const char* const*)b;
  return compare_semver_desc_c(sa, sb);
}

static int is_fabric_at_least_c(const char* v, int mj, int mn, int pt) {
  int t[4];
  parse_semver_tuple_c(v, t, NULL);
  if (t[0] != mj) return t[0] > mj;
  if (t[1] != mn) return t[1] > mn;
  return t[2] >= pt;
}

static int needs_java25_mc_c(const char* gv) {
  if (!gv || !gv[0]) return 0;
  if (isdigit((unsigned char)gv[0]) && isdigit((unsigned char)gv[1])) {
    int num = (gv[0] - '0') * 10 + (gv[1] - '0');
    if ((gv[2] == '.' || gv[2] == 'w') && num >= 26) return 1;
  }
  return 0;
}

static int download_maven_lib(
    HINTERNET hSession,
    const char* name,
    const char* url_base,
    const char* expected_sha1,
    const wchar_t* libs_dir,
    PanCpMap* cp_map,
    char* err_buf,
    size_t err_cap) {
  char rel[512];
  if (!maven_coord_to_rel_path(name, rel, sizeof(rel))) return 0;
  wchar_t wrel[MAX_PATH], dest[MAX_PATH];
  utf8_to_wide(rel, wrel, MAX_PATH);
  for (int k = 0; wrel[k]; k++) if (wrel[k] == L'/') wrel[k] = L'\\';
  _snwprintf(dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel);
  dest[MAX_PATH - 1] = L'\0';

  if (file_exists_nonempty_w(dest)) {
    int reuse = (!expected_sha1 || !expected_sha1[0]);
    if (!reuse) {
      char actual[41];
      if (compute_file_sha1_hex(dest, actual) && _stricmp(actual, expected_sha1) == 0) reuse = 1;
    }
    if (reuse) {
      char ga[256];
      split_ga_key(name, ga, sizeof(ga));
      cpmap_set(cp_map, ga, dest);
      return 1;
    }
  }

  const char* repos[7] = {
    (url_base && url_base[0]) ? url_base : NULL,
    "https://libraries.minecraft.net/",
    "https://maven.minecraftforge.net/",
    "https://maven.neoforged.net/releases/",
    "https://maven.fabricmc.net/",
    "https://maven.quiltmc.org/repository/release/",
    "https://repo1.maven.org/maven2/"
  };
  for (int r = 0; r < 7; r++) {
    if (!repos[r]) continue;
    char full_url[768];
    size_t blen = strlen(repos[r]);
    snprintf(full_url, sizeof(full_url), "%s%s%s",
             repos[r], (blen > 0 && repos[r][blen - 1] == '/') ? "" : "/", rel);
    char local_err[256] = {0};
    if (http_download_file(hSession, full_url, dest, expected_sha1, local_err, sizeof(local_err))) {
      char ga[256];
      split_ga_key(name, ga, sizeof(ga));
      cpmap_set(cp_map, ga, dest);
      return 1;
    }
  }
  if (err_buf) {
    _snprintf(err_buf, err_cap, "No se pudo descargar la librería %s", name);
  }
  return 0;
}

static int apply_loader_json_libs(
    HINTERNET hSession,
    const PanJsonValue* ljson,
    const wchar_t* libs_dir,
    PanCpMap* cp_map,
    char* main_class,
    size_t main_cap,
    char* version_name,
    size_t vn_cap,
    PanStrList* extra_jvm,
    PanStrList* extra_game,
    char* err_buf,
    size_t err_cap) {
  if (!ljson || ljson->type != PAN_JSON_OBJECT) return 0;
  const char* lid = pan_json_str(pan_json_get(ljson, "id"), NULL);
  if (lid && lid[0] && version_name && vn_cap > 0) {
    strncpy(version_name, lid, vn_cap - 1);
    version_name[vn_cap - 1] = '\0';
  }
  const char* mc = pan_json_str(pan_json_get(ljson, "mainClass"), NULL);
  if (mc && mc[0]) {
    strncpy(main_class, mc, main_cap - 1);
    main_class[main_cap - 1] = '\0';
  }

  const PanJsonValue* libs = pan_json_get(ljson, "libraries");
  if (libs && libs->type == PAN_JSON_ARRAY) {
    for (size_t i = 0; i < libs->u.arr.count; i++) {
      const PanJsonValue* lib = libs->u.arr.items[i];
      if (!test_mojang_rules(pan_json_get(lib, "rules"))) continue;
      const char* lname = pan_json_str(pan_json_get(lib, "name"), "");
      if (!lname[0] || is_incompatible_win64_coord(lname)) continue;
      const char* flib_sha = pan_json_str(pan_json_get(lib, "sha1"), "");
      const PanJsonValue* art = pan_json_get(pan_json_get(lib, "downloads"), "artifact");
      if (art) {
        const char* aurl = pan_json_str(pan_json_get(art, "url"), "");
        const char* apath = pan_json_str(pan_json_get(art, "path"), "");
        const char* asha = pan_json_str(pan_json_get(art, "sha1"), flib_sha);
        if (apath[0] && is_safe_rel_path_a(apath)) {
          wchar_t wrel[MAX_PATH], dest[MAX_PATH];
          utf8_to_wide(apath, wrel, MAX_PATH);
          for (int k = 0; wrel[k]; k++) if (wrel[k] == L'/') wrel[k] = L'\\';
          _snwprintf(dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel);
          dest[MAX_PATH - 1] = L'\0';
          if (aurl[0] && http_download_file(hSession, aurl, dest, asha, err_buf, err_cap)) {
            char ga[256];
            split_ga_key(lname, ga, sizeof(ga));
            cpmap_set(cp_map, ga, dest);
            continue;
          }
        }
      }
      const char* base_url = pan_json_str(pan_json_get(lib, "url"), "");
      if (!download_maven_lib(hSession, lname, base_url, flib_sha, libs_dir, cp_map, err_buf, err_cap)) {
        return 0;
      }
    }
  }

  const PanJsonValue* args_obj = pan_json_get(ljson, "arguments");
  if (args_obj) {
    const PanJsonValue* ajvm = pan_json_get(args_obj, "jvm");
    if (ajvm && ajvm->type == PAN_JSON_ARRAY) {
      for (size_t i = 0; i < ajvm->u.arr.count; i++) {
        const PanJsonValue* item = ajvm->u.arr.items[i];
        if (item->type == PAN_JSON_STRING && item->u.str && item->u.str[0]) {
          strlist_add(extra_jvm, item->u.str);
        } else if (item->type == PAN_JSON_OBJECT && test_mojang_rules(pan_json_get(item, "rules"))) {
          const PanJsonValue* val = pan_json_get(item, "value");
          if (val && val->type == PAN_JSON_STRING && val->u.str && val->u.str[0]) {
            strlist_add(extra_jvm, val->u.str);
          } else if (val && val->type == PAN_JSON_ARRAY) {
            for (size_t k = 0; k < val->u.arr.count; k++) {
              const char* vs = pan_json_str(val->u.arr.items[k], NULL);
              if (vs && vs[0]) strlist_add(extra_jvm, vs);
            }
          }
        }
      }
    }
    const PanJsonValue* agame = pan_json_get(args_obj, "game");
    if (agame && agame->type == PAN_JSON_ARRAY) {
      for (size_t i = 0; i < agame->u.arr.count; i++) {
        const PanJsonValue* item = agame->u.arr.items[i];
        if (item->type == PAN_JSON_STRING && item->u.str && item->u.str[0]) {
          strlist_add(extra_game, item->u.str);
        } else if (item->type == PAN_JSON_OBJECT && test_mojang_rules(pan_json_get(item, "rules"))) {
          const PanJsonValue* val = pan_json_get(item, "value");
          if (val && val->type == PAN_JSON_STRING && val->u.str && val->u.str[0]) {
            strlist_add(extra_game, val->u.str);
          } else if (val && val->type == PAN_JSON_ARRAY) {
            for (size_t k = 0; k < val->u.arr.count; k++) {
              const char* vs = pan_json_str(val->u.arr.items[k], NULL);
              if (vs && vs[0]) strlist_add(extra_game, vs);
            }
          }
        }
      }
    }
  } else {
    const char* legacy_mc = pan_json_str(pan_json_get(ljson, "minecraftArguments"), NULL);
    if (legacy_mc && legacy_mc[0] && extra_game) {
      extra_game->count = 0; /* Replace Mojang legacy args when Forge overrides minecraftArguments */
      char* copy = xstrdup(legacy_mc);
      char* ctx = NULL;
      for (char* tok = strtok_s(copy, " ", &ctx); tok; tok = strtok_s(NULL, " ", &ctx)) {
        if (tok[0]) strlist_add(extra_game, tok);
      }
      free(copy);
    }
  }
  return 1;
}

typedef struct {
  char version_id[128];
  char* install_profile_json;
  size_t install_profile_len;
  uint8_t* universal_jar;
  size_t universal_len;
  int has_version_json;
} PanInstallerInspect;

static int inspect_forge_zip_cb(
    const char* name,
    const uint8_t* data,
    size_t data_len,
    size_t idx,
    size_t total,
    void* user) {
  (void)idx;
  (void)total;
  PanInstallerInspect* ins = (PanInstallerInspect*)user;
  if (strcmp(name, "version.json") == 0) {
    ins->has_version_json = 1;
    PanJsonValue* vj = pan_json_parse((const char*)data, data_len);
    if (vj) {
      const char* vid = pan_json_str(pan_json_get(vj, "id"), NULL);
      if (vid && vid[0]) {
        strncpy(ins->version_id, vid, sizeof(ins->version_id) - 1);
      }
      pan_json_free(vj);
    }
  } else if (strcmp(name, "install_profile.json") == 0 && !ins->install_profile_json) {
    ins->install_profile_json = (char*)malloc(data_len + 1);
    if (ins->install_profile_json) {
      memcpy(ins->install_profile_json, data, data_len);
      ins->install_profile_json[data_len] = '\0';
      ins->install_profile_len = data_len;
    }
  } else if (!ins->universal_jar && strstr(name, "forge-") && strstr(name, "-universal.jar")) {
    ins->universal_jar = (uint8_t*)malloc(data_len);
    if (ins->universal_jar) {
      memcpy(ins->universal_jar, data, data_len);
      ins->universal_len = data_len;
    }
  }
  return 1;
}

static int run_jar_install_client(const wchar_t* java_exe, const wchar_t* jar_path, const wchar_t* base_dir, char* err_out, size_t err_cap) {
  wchar_t prof_path[MAX_PATH];
  _snwprintf(prof_path, MAX_PATH, L"%ls\\launcher_profiles.json", base_dir);
  prof_path[MAX_PATH - 1] = L'\0';
  if (!file_exists_nonempty_w(prof_path)) {
    const char* empty_prof = "{\"profiles\":{}}";
    write_entire_file_w(prof_path, empty_prof, strlen(empty_prof));
  }

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;
  HANDLE hRead = NULL, hWrite = NULL;
  int has_pipe = CreatePipe(&hRead, &hWrite, &sa, 0);
  if (has_pipe) SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

  wchar_t cmd[2048];
  _snwprintf(cmd, 2048, L"\"%ls\" -jar \"%ls\" --installClient \"%ls\"", java_exe, jar_path, base_dir);
  cmd[2047] = L'\0';

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  if (has_pipe) {
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = hWrite;
    si.hStdError = hWrite;
    si.hStdInput = INVALID_HANDLE_VALUE;
  }

  if (!CreateProcessW(java_exe, cmd, NULL, NULL, has_pipe ? TRUE : FALSE, CREATE_NO_WINDOW, NULL, base_dir, &si, &pi)) {
    if (hWrite) CloseHandle(hWrite);
    if (hRead) CloseHandle(hRead);
    if (err_out) _snprintf(err_out, err_cap, "No se pudo ejecutar instalador Java (%lu).", GetLastError());
    return 0;
  }
  if (hWrite) {
    CloseHandle(hWrite);
    hWrite = NULL;
  }

  char log_buf[2048] = {0};
  DWORD log_len = 0;
  if (has_pipe && hRead) {
    DWORD rd = 0;
    while (log_len + 1 < sizeof(log_buf) &&
           ReadFile(hRead, log_buf + log_len, (DWORD)(sizeof(log_buf) - 1 - log_len), &rd, NULL) && rd > 0) {
      log_len += rd;
    }
    log_buf[log_len] = '\0';
    CloseHandle(hRead);
    hRead = NULL;
  }

  DWORD wr = WaitForSingleObject(pi.hProcess, 240000);
  DWORD exit_code = 1;
  if (wr == WAIT_OBJECT_0) {
    GetExitCodeProcess(pi.hProcess, &exit_code);
  } else {
    TerminateProcess(pi.hProcess, 1);
  }
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  if (exit_code != 0) {
    if (err_out) {
      const char* tail = log_buf;
      if (log_len > 360) tail = log_buf + (log_len - 360);
      if (tail[0]) {
        _snprintf(err_out, err_cap, "El instalador oficial devolvió error (código %lu): %s", (unsigned long)exit_code, tail);
      } else {
        _snprintf(err_out, err_cap, "El instalador oficial devolvió error (código %lu).", (unsigned long)exit_code);
      }
    }
    return 0;
  }
  return 1;
}

static int loader_has_missing_local_libs_w(const PanJsonValue* ljson, const wchar_t* libs_dir) {
  if (!ljson || !libs_dir) return 1;
  const PanJsonValue* libs = pan_json_get(ljson, "libraries");
  if (!libs || libs->type != PAN_JSON_ARRAY) return 0;
  for (size_t i = 0; i < libs->u.arr.count; i++) {
    const PanJsonValue* lib = libs->u.arr.items[i];
    if (!test_mojang_rules(pan_json_get(lib, "rules"))) continue;
    const PanJsonValue* art = pan_json_get(pan_json_get(lib, "downloads"), "artifact");
    const char* aurl = art ? pan_json_str(pan_json_get(art, "url"), "") : "";
    const char* apath = art ? pan_json_str(pan_json_get(art, "path"), "") : "";
    if (!aurl[0] && apath[0] && is_safe_rel_path_a(apath)) {
      wchar_t wrel[MAX_PATH], dest[MAX_PATH];
      utf8_to_wide(apath, wrel, MAX_PATH);
      for (int k = 0; wrel[k]; k++) if (wrel[k] == L'/') wrel[k] = L'\\';
      _snwprintf(dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel);
      dest[MAX_PATH - 1] = L'\0';
      if (!file_exists_nonempty_w(dest)) return 1;
    }
  }
  return 0;
}

static void normalize_loader_name(const char* raw, char* out, size_t cap) {
  char low[64] = {0};
  size_t i = 0;
  for (; raw && raw[i] && i + 1 < sizeof(low); i++) {
    low[i] = (char)tolower((unsigned char)raw[i]);
  }
  low[i] = '\0';
  if (strcmp(low, "fabric") == 0) strncpy(out, "Fabric", cap - 1);
  else if (strcmp(low, "forge") == 0) strncpy(out, "Forge", cap - 1);
  else if (strcmp(low, "neoforge") == 0) strncpy(out, "NeoForge", cap - 1);
  else if (strcmp(low, "quilt") == 0) strncpy(out, "Quilt", cap - 1);
  else strncpy(out, "Vanilla", cap - 1);
  out[cap - 1] = '\0';
}

static DWORD WINAPI LaunchWorkerThread(LPVOID param) {
  (void)param;
  HINTERNET hSession = NULL;
  PanJsonValue* req_json = NULL;
  PanJsonValue* mc_json = NULL;
  PanJsonValue* loader_json = NULL;
  PanJsonValue* asset_idx_json = NULL;
  PanCpMap cp_map = {0};
  PanStrList extra_jvm = {0};
  PanStrList loader_game = {0};
  PanStrList all_args = {0};

  char err_msg[1024] = {0};
  char mc_ver[64] = "1.21.4";
  char loader[64] = "Vanilla";
  char req_loader_ver[96] = {0};
  char version_name[128] = "1.21.4";
  char inst_dir_utf8[MAX_PATH * 3] = {0};

  char* raw_req = NULL;
  size_t raw_len = 0;
  EnterCriticalSection(&g_mc.cs);
  raw_req = g_mc.pending_req_json;
  raw_len = g_mc.pending_req_len;
  g_mc.pending_req_json = NULL;
  g_mc.pending_req_len = 0;
  LeaveCriticalSection(&g_mc.cs);

  if (!raw_req || raw_len == 0) {
    set_pan_status("error", 100, "No se pudo iniciar Minecraft Java", "Solicitud de lanzamiento vacía.", 0, mc_ver, "");
    InterlockedExchange(&g_mc.launching, 0);
    return 1;
  }

  req_json = pan_json_parse(raw_req, raw_len);
  free(raw_req);
  if (!req_json || req_json->type != PAN_JSON_OBJECT) {
    set_pan_status("error", 100, "No se pudo iniciar Minecraft Java", "JSON de lanzamiento inválido.", 0, mc_ver, "");
    InterlockedExchange(&g_mc.launching, 0);
    return 1;
  }

  const char* v_str = pan_json_str(pan_json_get(req_json, "mcVersion"), "1.21.4");
  if (!is_safe_version_token_a(v_str)) v_str = "1.21.4";
  strncpy(mc_ver, v_str, sizeof(mc_ver) - 1);
  mc_ver[sizeof(mc_ver) - 1] = '\0';
  strncpy(version_name, mc_ver, sizeof(version_name) - 1);
  version_name[sizeof(version_name) - 1] = '\0';
  normalize_loader_name(pan_json_str(pan_json_get(req_json, "loader"), "Vanilla"), loader, sizeof(loader));
  const char* lv_str = pan_json_str(pan_json_get(req_json, "loaderVersion"), "");
  if (lv_str && lv_str[0] && is_safe_version_token_a(lv_str)) {
    strncpy(req_loader_ver, lv_str, sizeof(req_loader_ver) - 1);
    req_loader_ver[sizeof(req_loader_ver) - 1] = '\0';
  } else {
    req_loader_ver[0] = '\0';
  }
  const char* close_beh = pan_json_str(pan_json_get(req_json, "closeBehavior"), "quit");
  int should_reopen = (_stricmp(close_beh, "quit") == 0);

  const char* raw_pid = pan_json_str(pan_json_get(req_json, "profileId"), "default");
  char safe_pid[128];
  size_t sp = 0;
  for (size_t i = 0; raw_pid[i] && sp + 1 < sizeof(safe_pid); i++) {
    unsigned char c = (unsigned char)raw_pid[i];
    safe_pid[sp++] = (isalnum(c) || c == '.' || c == '_' || c == '-') ? (char)c : '_';
  }
  if (sp == 0) {
    strcpy(safe_pid, "default");
  } else {
    safe_pid[sp] = '\0';
  }

  /* Isolate direct-mode instances per mcVersion + loader so natives/mods never collide */
  char inst_folder[192];
  if (strncmp(safe_pid, "inst-", 5) == 0) {
    _snprintf(inst_folder, sizeof(inst_folder), "%s", safe_pid);
  } else {
    char low_loader[32];
    size_t k = 0;
    for (; loader[k] && k + 1 < sizeof(low_loader); k++) low_loader[k] = (char)tolower((unsigned char)loader[k]);
    low_loader[k] = '\0';
    _snprintf(inst_folder, sizeof(inst_folder), "%s-%s-%s", safe_pid, mc_ver, low_loader);
  }
  inst_folder[sizeof(inst_folder) - 1] = '\0';

  wchar_t w_mc_ver[64], w_inst_folder[192];
  utf8_to_wide(mc_ver, w_mc_ver, 64);
  utf8_to_wide(inst_folder, w_inst_folder, 192);

  wchar_t versions_dir[MAX_PATH], libs_dir[MAX_PATH], assets_dir[MAX_PATH], runtime_dir[MAX_PATH];
  wchar_t instance_dir[MAX_PATH], natives_dir[MAX_PATH], mods_dir[MAX_PATH];
  _snwprintf(versions_dir, MAX_PATH, L"%ls\\versions", g_mc.base_dir);
  _snwprintf(libs_dir, MAX_PATH, L"%ls\\libraries", g_mc.base_dir);
  _snwprintf(assets_dir, MAX_PATH, L"%ls\\assets", g_mc.base_dir);
  _snwprintf(runtime_dir, MAX_PATH, L"%ls\\runtime", g_mc.base_dir);
  _snwprintf(instance_dir, MAX_PATH, L"%ls\\instances\\%ls", g_mc.base_dir, w_inst_folder);
  _snwprintf(natives_dir, MAX_PATH, L"%ls\\natives", instance_dir);
  _snwprintf(mods_dir, MAX_PATH, L"%ls\\mods", instance_dir);

  ensure_dir_w(versions_dir);
  ensure_dir_w(libs_dir);
  ensure_dir_w(assets_dir);
  ensure_dir_w(runtime_dir);
  ensure_dir_w(instance_dir);
  ensure_dir_w(natives_dir);
  clean_natives_dir_w(natives_dir);
  {
    wchar_t subnat[MAX_PATH];
    _snwprintf(subnat, MAX_PATH, L"%ls\\java", natives_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\jna", natives_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\lwjgl", natives_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\netty", natives_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\server-resource-packs", instance_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\downloads", instance_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\logs", instance_dir); ensure_dir_w(subnat);
    _snwprintf(subnat, MAX_PATH, L"%ls\\crash-reports", instance_dir); ensure_dir_w(subnat);
  }
  wchar_t shared_dir[MAX_PATH] = {0};
  ensure_dir_w(mods_dir);
  wide_to_utf8(instance_dir, inst_dir_utf8, sizeof(inst_dir_utf8));

  wchar_t libs_dir_w[MAX_PATH];
  wcscpy(libs_dir_w, libs_dir);
  char libs_utf8[MAX_PATH * 3], assets_utf8[MAX_PATH * 3], natives_utf8[MAX_PATH * 3];
  wide_to_utf8(libs_dir_w, libs_utf8, sizeof(libs_utf8));
  wide_to_utf8(assets_dir, assets_utf8, sizeof(assets_utf8));
  wide_to_utf8(natives_dir, natives_utf8, sizeof(natives_utf8));

  hSession = create_winhttp_session();
  if (!hSession) {
    snprintf(err_msg, sizeof(err_msg), "No se pudo inicializar WinHTTP en Windows.");
    goto on_error;
  }

  /* 1. Mojang Version Manifest */
  set_pan_status("downloading", 8, "Obteniendo manifiesto oficial de Mojang...", "", 0, mc_ver, inst_dir_utf8);
  wchar_t mc_json_path[MAX_PATH];
  _snwprintf(mc_json_path, MAX_PATH, L"%ls\\%ls\\%ls.json", versions_dir, w_mc_ver, w_mc_ver);

  if (!file_exists_nonempty_w(mc_json_path)) {
    PanJsonValue* manifest = http_get_json(hSession, "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
                                           err_msg, sizeof(err_msg));
    if (!manifest) goto on_error;
    const PanJsonValue* vers = pan_json_get(manifest, "versions");
    const char* ver_url = NULL;
    if (vers && vers->type == PAN_JSON_ARRAY) {
      for (size_t i = 0; i < vers->u.arr.count; i++) {
        const PanJsonValue* item = vers->u.arr.items[i];
        const char* id = pan_json_str(pan_json_get(item, "id"), "");
        if (strcmp(id, mc_ver) == 0) {
          ver_url = pan_json_str(pan_json_get(item, "url"), NULL);
          break;
        }
      }
    }
    if (!ver_url) {
      pan_json_free(manifest);
      snprintf(err_msg, sizeof(err_msg), "No se encontró Minecraft %s en Mojang Piston Meta.", mc_ver);
      goto on_error;
    }
    int dl_ok = http_download_file(hSession, ver_url, mc_json_path, NULL, err_msg, sizeof(err_msg));
    pan_json_free(manifest);
    if (!dl_ok) goto on_error;
  }

  {
    size_t jlen = 0;
    uint8_t* jraw = read_entire_file_w(mc_json_path, &jlen);
    if (!jraw) {
      snprintf(err_msg, sizeof(err_msg), "No se pudo leer %s.json", mc_ver);
      goto on_error;
    }
    mc_json = pan_json_parse((const char*)jraw, jlen);
    free(jraw);
    if (!mc_json) {
      snprintf(err_msg, sizeof(err_msg), "Manifiesto %s.json corrupto.", mc_ver);
      goto on_error;
    }
  }

  /* 2. Java Runtime (use existing user/system Java >= req_java before managed auto-install) */
  int req_java = 8;
  const PanJsonValue* jv = pan_json_get(mc_json, "javaVersion");
  if (jv) req_java = (int)pan_json_num(pan_json_get(jv, "majorVersion"), 8);
  else req_java = required_java_for_mc_c(mc_ver);
  int java_major = (req_java >= 25) ? req_java : (req_java >= 21 ? 21 : (req_java >= 17 ? 17 : 8));
  const char* custom_java = pan_json_str(pan_json_get(req_json, "javaPath"), "");

  wchar_t jre_dir[MAX_PATH], javaw_path[MAX_PATH];
  _snwprintf(jre_dir, MAX_PATH, L"%ls\\jre%d", runtime_dir, java_major);
  int have_java = find_matching_javaw_in_tree(jre_dir, java_major, 0, javaw_path, MAX_PATH);
  if (!have_java) {
    have_java = find_system_javaw(java_major, custom_java, javaw_path, MAX_PATH);
    if (have_java) {
      set_pan_statusf("downloading", 26, "Usando Java %d ya instalado en tu PC...", java_major);
    }
  }
  if (!have_java) {
    char src_used[32] = {0};
    if (!install_managed_java_w(hSession, java_major, runtime_dir, javaw_path, MAX_PATH,
                                src_used, sizeof(src_used), err_msg, sizeof(err_msg), 1)) {
      goto on_error;
    }
  }

  /* 3. Client JAR */
  set_pan_statusf("downloading", 30, "Descargando cliente oficial de Minecraft %s...", mc_ver);
  wchar_t client_jar[MAX_PATH];
  _snwprintf(client_jar, MAX_PATH, L"%ls\\%ls\\%ls.jar", versions_dir, w_mc_ver, w_mc_ver);
  {
    const PanJsonValue* dl_client = pan_json_get(pan_json_get(mc_json, "downloads"), "client");
    const char* c_url = pan_json_str(pan_json_get(dl_client, "url"), NULL);
    const char* c_sha = pan_json_str(pan_json_get(dl_client, "sha1"), "");
    if (!c_url) {
      snprintf(err_msg, sizeof(err_msg), "Falta URL de client.jar en manifiesto Mojang.");
      goto on_error;
    }
    if (!http_download_file(hSession, c_url, client_jar, c_sha, err_msg, sizeof(err_msg))) goto on_error;
  }

  /* 4. Mojang Libraries & Windows Natives (Parallel) */
  set_pan_status("downloading", 38, "Verificando librerías de Minecraft y natives Windows...", "", 0, NULL, NULL);
  {
    const PanJsonValue* libs = pan_json_get(mc_json, "libraries");
    size_t max_tasks = (libs && libs->type == PAN_JSON_ARRAY) ? libs->u.arr.count * 2 + 4 : 4;
    PanDlTask* tasks = (PanDlTask*)calloc(max_tasks, sizeof(PanDlTask));
    size_t tcnt = 0;

    if (libs && libs->type == PAN_JSON_ARRAY) {
      for (size_t i = 0; i < libs->u.arr.count; i++) {
        const PanJsonValue* lib = libs->u.arr.items[i];
        if (!test_mojang_rules(pan_json_get(lib, "rules"))) continue;
        const char* lname = pan_json_str(pan_json_get(lib, "name"), "");
        if (is_incompatible_win64_coord(lname)) continue;

        const PanJsonValue* dls = pan_json_get(lib, "downloads");
        const PanJsonValue* nat_obj = pan_json_get(lib, "natives");
        const PanJsonValue* art = pan_json_get(dls, "artifact");
        if (art) {
          const char* aurl = pan_json_str(pan_json_get(art, "url"), NULL);
          const char* apath = pan_json_str(pan_json_get(art, "path"), NULL);
          const char* asha = pan_json_str(pan_json_get(art, "sha1"), "");
          if (aurl && apath && is_safe_rel_path_a(apath) && tcnt < max_tasks) {
            wchar_t wrel[MAX_PATH];
            utf8_to_wide(apath, wrel, MAX_PATH);
            for (int k = 0; wrel[k]; k++) if (wrel[k] == L'/') wrel[k] = L'\\';
            PanDlTask* t = &tasks[tcnt++];
            strncpy(t->url, aurl, sizeof(t->url) - 1);
            _snwprintf(t->dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel);
            strncpy(t->sha1, asha, sizeof(t->sha1) - 1);
            if (strstr(lname, ":natives-windows")) {
              t->is_native_jar = 1;
            }
            {
              char ga[256];
              split_ga_key(lname, ga, sizeof(ga));
              cpmap_set(&cp_map, ga, t->dest);
            }
          }
        }

        const PanJsonValue* cls_obj = pan_json_get(dls, "classifiers");
        if (cls_obj) {
          char resolved_key[64] = "natives-windows";
          const char* win_key = pan_json_str(pan_json_get(nat_obj, "windows"), NULL);
          if (win_key) {
            str_replace_all(win_key, "${arch}", "64", resolved_key, sizeof(resolved_key));
          }
          const PanJsonValue* c_nat = pan_json_get(cls_obj, resolved_key);
          if (c_nat && tcnt < max_tasks) {
            const char* nurl = pan_json_str(pan_json_get(c_nat, "url"), NULL);
            const char* npath = pan_json_str(pan_json_get(c_nat, "path"), NULL);
            const char* nsha = pan_json_str(pan_json_get(c_nat, "sha1"), "");
            if (nurl && npath && is_safe_rel_path_a(npath)) {
              wchar_t wrel[MAX_PATH];
              utf8_to_wide(npath, wrel, MAX_PATH);
              for (int k = 0; wrel[k]; k++) if (wrel[k] == L'/') wrel[k] = L'\\';
              PanDlTask* t = &tasks[tcnt++];
              strncpy(t->url, nurl, sizeof(t->url) - 1);
              _snwprintf(t->dest, MAX_PATH, L"%ls\\%ls", libs_dir, wrel);
              strncpy(t->sha1, nsha, sizeof(t->sha1) - 1);
              t->is_native_jar = 1;
              {
                char ga_base[220], ga_nat[256];
                split_ga_key(lname, ga_base, sizeof(ga_base));
                _snprintf(ga_nat, sizeof(ga_nat), "%s:%s", ga_base, resolved_key);
                ga_nat[sizeof(ga_nat) - 1] = '\0';
                cpmap_set(&cp_map, ga_nat, t->dest);
              }
            }
          }
        }
      }
    }

    PanDlPool pool = {0};
    pool.tasks = tasks;
    pool.count = tcnt;
    pool.natives_dir = natives_dir;
    pool.base_pct = 38;
    pool.span_pct = 18;
    pool.label = "Verificando librerías";
    pool.fatal_on_fail = 1;
    int ok = run_dl_pool(&pool, 6);
    if (!ok) {
      strncpy(err_msg, pool.fail_msg, sizeof(err_msg) - 1);
      free(tasks);
      goto on_error;
    }
    free(tasks);
  }

  /* 5. Assets Index & Objects */
  set_pan_status("downloading", 58, "Verificando índice de assets (texturas y sonido)...", "", 0, NULL, NULL);
  const char* asset_id = pan_json_str(pan_json_get(pan_json_get(mc_json, "assetIndex"), "id"), "17");
  {
    const PanJsonValue* ai_meta = pan_json_get(mc_json, "assetIndex");
    const char* ai_url = pan_json_str(pan_json_get(ai_meta, "url"), NULL);
    const char* ai_sha = pan_json_str(pan_json_get(ai_meta, "sha1"), "");
    wchar_t w_aid[64], ai_path[MAX_PATH];
    utf8_to_wide(asset_id, w_aid, 64);
    _snwprintf(ai_path, MAX_PATH, L"%ls\\indexes\\%ls.json", assets_dir, w_aid);
    if (!ai_url || !http_download_file(hSession, ai_url, ai_path, ai_sha, err_msg, sizeof(err_msg))) {
      if (!err_msg[0]) snprintf(err_msg, sizeof(err_msg), "Falta índice de assets.");
      goto on_error;
    }
    size_t alen = 0;
    uint8_t* araw = read_entire_file_w(ai_path, &alen);
    asset_idx_json = araw ? pan_json_parse((const char*)araw, alen) : NULL;
    free(araw);
    if (!asset_idx_json) {
      snprintf(err_msg, sizeof(err_msg), "Índice de assets inválido.");
      goto on_error;
    }

    const PanJsonValue* objs = pan_json_get(asset_idx_json, "objects");
    if (objs && objs->type == PAN_JSON_OBJECT && objs->u.obj.count > 0) {
      wchar_t appdata[MAX_PATH] = {0};
      GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH);
      wchar_t mc_local_objs[MAX_PATH];
      _snwprintf(mc_local_objs, MAX_PATH, L"%ls\\.minecraft\\assets\\objects", appdata);

      PanDlTask* atasks = (PanDlTask*)calloc(objs->u.obj.count, sizeof(PanDlTask));
      size_t acnt = 0;
      for (size_t i = 0; i < objs->u.obj.count; i++) {
        const PanJsonValue* ov = objs->u.obj.pairs[i].val;
        const char* hash = pan_json_str(pan_json_get(ov, "hash"), "");
        if (strlen(hash) < 3) continue;
        wchar_t wpref[4], whash[128];
        wpref[0] = (wchar_t)hash[0];
        wpref[1] = (wchar_t)hash[1];
        wpref[2] = L'\0';
        utf8_to_wide(hash, whash, 128);
        wchar_t dest[MAX_PATH];
        _snwprintf(dest, MAX_PATH, L"%ls\\objects\\%ls\\%ls", assets_dir, wpref, whash);
        if (file_exists_nonempty_w(dest)) continue;

        PanDlTask* t = &atasks[acnt++];
        snprintf(t->url, sizeof(t->url), "https://resources.download.minecraft.net/%.2s/%s", hash, hash);
        wcscpy(t->dest, dest);
        wchar_t mc_src[MAX_PATH];
        _snwprintf(mc_src, MAX_PATH, L"%ls\\%ls\\%ls", mc_local_objs, wpref, whash);
        if (appdata[0] && file_exists_nonempty_w(mc_src)) {
          t->copy_mc_local = 1;
          wcscpy(t->mc_local_src, mc_src);
        }
      }

      if (acnt > 0) {
        set_pan_statusf("downloading", 62, "Descargando %llu assets en paralelo...", (unsigned long long)acnt);
        PanDlPool apool = {0};
        apool.tasks = atasks;
        apool.count = acnt;
        apool.base_pct = 62;
        apool.span_pct = 16;
        apool.label = "Assets descargados";
        apool.fatal_on_fail = 0;
        run_dl_pool(&apool, 8);
      }
      free(atasks);
    }
  }

  /* 6. Mod Loaders: Vanilla / Fabric / Quilt / Forge / NeoForge */
  char main_class[256];
  strncpy(main_class, pan_json_str(pan_json_get(mc_json, "mainClass"), "net.minecraft.client.main.Main"), sizeof(main_class) - 1);
  main_class[sizeof(main_class) - 1] = '\0';

  int modded_ready = 0;
  if (strcmp(loader, "Fabric") == 0) {
    set_pan_statusf("downloading", 80, "Instalando Fabric Loader para Minecraft %s...", mc_ver);
    char lurl[256];
    snprintf(lurl, sizeof(lurl), "https://meta.fabricmc.net/v2/versions/loader/%s", mc_ver);
    char tmp_err[256] = {0};
    DWORD http_status = 0;
    PanJsonValue* loaders = http_get_json_status(hSession, lurl, &http_status, tmp_err, sizeof(tmp_err));
    const char* f_ver = NULL;
    if (loaders && loaders->type == PAN_JSON_ARRAY && loaders->u.arr.count > 0) {
      int need_j25 = (java_major >= 25);
      if (need_j25 && req_loader_ver[0] && !is_fabric_at_least_c(req_loader_ver, 0, 19, 5)) {
        req_loader_ver[0] = '\0';
      }
      int use_min = 0;
      if (need_j25) {
        for (size_t i = 0; i < loaders->u.arr.count; i++) {
          const char* v = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[i], "loader"), "version"), NULL);
          if (v && is_fabric_at_least_c(v, 0, 19, 5)) { use_min = 195; break; }
        }
        if (!use_min) {
          for (size_t i = 0; i < loaders->u.arr.count; i++) {
            const char* v = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[i], "loader"), "version"), NULL);
            if (v && is_fabric_at_least_c(v, 0, 18, 4)) { use_min = 184; break; }
          }
        }
      }
      if (req_loader_ver[0]) {
        for (size_t i = 0; i < loaders->u.arr.count; i++) {
          const char* v = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[i], "loader"), "version"), NULL);
          if (v && strcmp(v, req_loader_ver) == 0) { f_ver = v; break; }
        }
      }
      if (!f_ver) {
        int best_stable = -1;
        for (size_t i = 0; i < loaders->u.arr.count; i++) {
          const PanJsonValue* lnode = pan_json_get(loaders->u.arr.items[i], "loader");
          const char* v = pan_json_str(pan_json_get(lnode, "version"), NULL);
          if (!v || !v[0]) continue;
          if (use_min == 195 && !is_fabric_at_least_c(v, 0, 19, 5)) continue;
          if (use_min == 184 && !is_fabric_at_least_c(v, 0, 18, 4)) continue;
          int st = pan_json_bool(pan_json_get(lnode, "stable"), 0) ? 1 : 0;
          if (!f_ver || st > best_stable || (st == best_stable && compare_semver_desc_c(v, f_ver) < 0)) {
            f_ver = v;
            best_stable = st;
          }
        }
      }
      if (!f_ver) f_ver = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[0], "loader"), "version"), NULL);
    }
    if (!f_ver) {
      if (loaders) pan_json_free(loaders);
      if (http_status == 400 || http_status == 404 || loaders != NULL) {
        snprintf(err_msg, sizeof(err_msg), "Fabric no publica compilaciones oficiales para Minecraft %s. Cambia a Vanilla o Forge.", mc_ver);
      } else {
        snprintf(err_msg, sizeof(err_msg), "No se pudo consultar Fabric para Minecraft %s (%s).", mc_ver, tmp_err[0] ? tmp_err : "sin conexión");
      }
      goto on_error;
    }
    char purl[320];
    snprintf(purl, sizeof(purl), "https://meta.fabricmc.net/v2/versions/loader/%s/%s/profile/json", mc_ver, f_ver);
    loader_json = http_get_json(hSession, purl, err_msg, sizeof(err_msg));
    pan_json_free(loaders);
    if (!loader_json) goto on_error;
    if (!apply_loader_json_libs(hSession, loader_json, libs_dir, &cp_map, main_class, sizeof(main_class),
                                version_name, sizeof(version_name), &extra_jvm, &loader_game, err_msg, sizeof(err_msg))) {
      goto on_error;
    }
    if (!cpmap_find(&cp_map, "net.fabricmc:fabric-loader")) {
      snprintf(err_msg, sizeof(err_msg), "Fabric Loader (%s) no quedó en el classpath para Minecraft %s.", f_ver, mc_ver);
      goto on_error;
    }
    modded_ready = 1;
  } else if (strcmp(loader, "Quilt") == 0) {
    set_pan_statusf("downloading", 80, "Instalando Quilt Loader para Minecraft %s...", mc_ver);
    char qurl[256];
    snprintf(qurl, sizeof(qurl), "https://meta.quiltmc.org/v3/versions/loader/%s", mc_ver);
    char tmp_err[256] = {0};
    DWORD http_status = 0;
    PanJsonValue* loaders = http_get_json_status(hSession, qurl, &http_status, tmp_err, sizeof(tmp_err));
    const char* q_ver = NULL;
    if (loaders && loaders->type == PAN_JSON_ARRAY && loaders->u.arr.count > 0) {
      if (req_loader_ver[0]) {
        for (size_t i = 0; i < loaders->u.arr.count; i++) {
          const char* v = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[i], "loader"), "version"), NULL);
          if (v && strcmp(v, req_loader_ver) == 0) { q_ver = v; break; }
        }
      }
      if (!q_ver) {
        int best_stable = -1;
        for (size_t i = 0; i < loaders->u.arr.count; i++) {
          const char* v = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[i], "loader"), "version"), NULL);
          if (!v || !v[0]) continue;
          int st = (!strstr(v, "-beta") && !strstr(v, "-alpha")) ? 1 : 0;
          if (!q_ver || st > best_stable || (st == best_stable && compare_semver_desc_c(v, q_ver) < 0)) {
            q_ver = v;
            best_stable = st;
          }
        }
      }
      if (!q_ver) q_ver = pan_json_str(pan_json_get(pan_json_get(loaders->u.arr.items[0], "loader"), "version"), NULL);
    }
    if (!q_ver) {
      if (loaders) pan_json_free(loaders);
      if (http_status == 400 || http_status == 404 || loaders != NULL) {
        snprintf(err_msg, sizeof(err_msg), "Quilt no publica compilaciones oficiales para Minecraft %s. Cambia a Vanilla o Fabric.", mc_ver);
      } else {
        snprintf(err_msg, sizeof(err_msg), "No se pudo consultar Quilt para Minecraft %s (%s).", mc_ver, tmp_err[0] ? tmp_err : "sin conexión");
      }
      goto on_error;
    }
    char purl[320];
    snprintf(purl, sizeof(purl), "https://meta.quiltmc.org/v3/versions/loader/%s/%s/profile/json", mc_ver, q_ver);
    loader_json = http_get_json(hSession, purl, err_msg, sizeof(err_msg));
    pan_json_free(loaders);
    if (!loader_json) goto on_error;
    if (!apply_loader_json_libs(hSession, loader_json, libs_dir, &cp_map, main_class, sizeof(main_class),
                                version_name, sizeof(version_name), &extra_jvm, &loader_game, err_msg, sizeof(err_msg))) {
      goto on_error;
    }
    modded_ready = 1;
  } else if (strcmp(loader, "Forge") == 0) {
    set_pan_statusf("downloading", 80, "Resolviendo Forge oficial para Minecraft %s...", mc_ver);
    char forge_full[128] = {0};
    {
      char prefix[80];
      snprintf(prefix, sizeof(prefix), "%s-", mc_ver);
      size_t plen = strlen(prefix);
      size_t xlen = 0;
      char* xml = http_get_text(hSession, "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml",
                                &xlen, err_msg, sizeof(err_msg));
      if (!xml) goto on_error;
      char* subs[512];
      int scnt = 0;
      const char* p = xml;
      while ((p = strstr(p, "<version>")) != NULL) {
        p += 9;
        const char* end = strstr(p, "</version>");
        if (!end) break;
        size_t vlen = (size_t)(end - p);
        if (vlen > plen && vlen < 120 && strncmp(p, prefix, plen) == 0) {
          char sub[120];
          memcpy(sub, p + plen, vlen - plen);
          sub[vlen - plen] = '\0';
          if (req_loader_ver[0] && strncmp(sub, req_loader_ver, strlen(req_loader_ver)) == 0 &&
              (sub[strlen(req_loader_ver)] == '\0' || sub[strlen(req_loader_ver)] == '-')) {
            snprintf(forge_full, sizeof(forge_full), "%s-%s", mc_ver, sub);
            break;
          }
          if (scnt < 512) subs[scnt++] = xstrdup(sub);
        }
        p = end;
      }
      if (!forge_full[0] && scnt > 0) {
        qsort(subs, (size_t)scnt, sizeof(char*), cmp_cstr_semver_desc);
        snprintf(forge_full, sizeof(forge_full), "%s-%s", mc_ver, subs[0]);
      }
      for (int i = 0; i < scnt; i++) free(subs[i]);
      free(xml);
    }
    if (!forge_full[0]) {
      snprintf(err_msg, sizeof(err_msg), "Forge no publica versiones para Minecraft %s.", mc_ver);
      goto on_error;
    }

    wchar_t w_ff[128], inst_jar[MAX_PATH];
    utf8_to_wide(forge_full, w_ff, 128);
    _snwprintf(inst_jar, MAX_PATH, L"%ls\\forge-%ls-installer.jar", runtime_dir, w_ff);
    inst_jar[MAX_PATH - 1] = L'\0';
    char iurl[512];
    snprintf(iurl, sizeof(iurl),
             "https://maven.minecraftforge.net/net/minecraftforge/forge/%s/forge-%s-installer.jar",
             forge_full, forge_full);
    set_pan_statusf("downloading", 82, "Descargando instalador Forge %s...", forge_full);
    if (!http_download_file(hSession, iurl, inst_jar, NULL, err_msg, sizeof(err_msg))) goto on_error;

    size_t zlen = 0;
    uint8_t* zbuf = read_entire_file_w(inst_jar, &zlen);
    if (!zbuf) {
      snprintf(err_msg, sizeof(err_msg), "No se pudo leer el instalador Forge %s.", forge_full);
      goto on_error;
    }
    PanInstallerInspect ins = {0};
    pan_zip_extract_memory(zbuf, zlen, inspect_forge_zip_cb, &ins);
    pan_zip_extract_memory(zbuf, zlen, extract_installer_maven_cb, (void*)libs_dir);
    free(zbuf);

    wchar_t ljson_path[MAX_PATH] = {0};
    if (ins.has_version_json && ins.version_id[0]) {
      wchar_t w_vid[128];
      utf8_to_wide(ins.version_id, w_vid, 128);
      _snwprintf(ljson_path, MAX_PATH, L"%ls\\%ls\\%ls.json", versions_dir, w_vid, w_vid);
      int need_install = !file_exists_nonempty_w(ljson_path);
      if (!need_install) {
        size_t lj_chk_len = 0;
        uint8_t* lj_chk_raw = read_entire_file_w(ljson_path, &lj_chk_len);
        PanJsonValue* lj_chk = lj_chk_raw ? pan_json_parse((const char*)lj_chk_raw, lj_chk_len) : NULL;
        free(lj_chk_raw);
        if (!lj_chk || loader_has_missing_local_libs_w(lj_chk, libs_dir)) need_install = 1;
        pan_json_free(lj_chk);
      }
      if (need_install) {
        wchar_t java_exe[MAX_PATH];
        javaw_to_java_exe(javaw_path, java_exe, MAX_PATH);
        set_pan_statusf("downloading", 84, "Instalando Forge %s en tu PC (puede tardar 15-40 s)...", forge_full);
        if (!run_jar_install_client(java_exe, inst_jar, g_mc.base_dir, err_msg, sizeof(err_msg))) {
          free(ins.install_profile_json);
          free(ins.universal_jar);
          goto on_error;
        }
      }
    } else if (ins.install_profile_json) {
      PanJsonValue* ip = pan_json_parse(ins.install_profile_json, ins.install_profile_len);
      const PanJsonValue* vi = ip ? pan_json_get(ip, "versionInfo") : NULL;
      const char* vi_id = vi ? pan_json_str(pan_json_get(vi, "id"), forge_full) : forge_full;
      wchar_t w_vid[128];
      utf8_to_wide(vi_id, w_vid, 128);
      _snwprintf(ljson_path, MAX_PATH, L"%ls\\%ls\\%ls.json", versions_dir, w_vid, w_vid);
      if (vi && !file_exists_nonempty_w(ljson_path)) {
        const char* vi_start = strstr(ins.install_profile_json, "\"versionInfo\"");
        const char* brace = vi_start ? strchr(vi_start, '{') : NULL;
        if (brace) {
          int depth = 0, in_s = 0, esc = 0;
          const char* endp = brace;
          for (; *endp; endp++) {
            char ch = *endp;
            if (esc) { esc = 0; continue; }
            if (ch == '\\' && in_s) { esc = 1; continue; }
            if (ch == '"') { in_s = !in_s; continue; }
            if (!in_s) {
              if (ch == '{') depth++;
              else if (ch == '}') { depth--; if (depth == 0) { endp++; break; } }
            }
          }
          if (depth == 0 && endp > brace) write_entire_file_w(ljson_path, brace, (size_t)(endp - brace));
        }
      }
      if (ins.universal_jar && ins.universal_len > 0) {
        wchar_t u_dest[MAX_PATH];
        _snwprintf(u_dest, MAX_PATH, L"%ls\\net\\minecraftforge\\forge\\%ls\\forge-%ls.jar", libs_dir, w_ff, w_ff);
        write_entire_file_w(u_dest, ins.universal_jar, ins.universal_len);
      }
      if (ip) pan_json_free(ip);
    }
    free(ins.install_profile_json);
    free(ins.universal_jar);

    if (!ljson_path[0] || !file_exists_nonempty_w(ljson_path)) {
      snprintf(err_msg, sizeof(err_msg), "No se generó el perfil de Forge %s.", forge_full);
      goto on_error;
    }
    size_t lj_len = 0;
    uint8_t* lj_raw = read_entire_file_w(ljson_path, &lj_len);
    loader_json = lj_raw ? pan_json_parse((const char*)lj_raw, lj_len) : NULL;
    free(lj_raw);
    if (!loader_json) {
      snprintf(err_msg, sizeof(err_msg), "Manifiesto de Forge inválido.");
      goto on_error;
    }
    if (!apply_loader_json_libs(hSession, loader_json, libs_dir, &cp_map, main_class, sizeof(main_class),
                                version_name, sizeof(version_name), &extra_jvm, &loader_game, err_msg, sizeof(err_msg))) {
      goto on_error;
    }
    modded_ready = 1;
  } else if (strcmp(loader, "NeoForge") == 0) {
    set_pan_statusf("downloading", 80, "Resolviendo NeoForge oficial para Minecraft %s...", mc_ver);
    char nf_ver[96] = {0};
    if (req_loader_ver[0]) {
      strncpy(nf_ver, req_loader_ver, sizeof(nf_ver) - 1);
    } else {
      char k1[64], k2[64];
      if (strncmp(mc_ver, "1.", 2) == 0) snprintf(k1, sizeof(k1), "%s.", mc_ver + 2);
      else snprintf(k1, sizeof(k1), "%s.", mc_ver);
      snprintf(k2, sizeof(k2), "%s.", mc_ver);
      size_t xlen = 0;
      char* xml = http_get_text(hSession, "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml",
                                &xlen, err_msg, sizeof(err_msg));
      if (!xml) goto on_error;
      char* cands[512];
      int ccnt = 0;
      const char* p = xml;
      while ((p = strstr(p, "<version>")) != NULL) {
        p += 9;
        const char* end = strstr(p, "</version>");
        if (!end) break;
        size_t vlen = (size_t)(end - p);
        if (vlen > 0 && vlen < sizeof(nf_ver)) {
          char cand[96];
          memcpy(cand, p, vlen);
          cand[vlen] = '\0';
          if (strncmp(cand, k1, strlen(k1)) == 0 || strncmp(cand, k2, strlen(k2)) == 0) {
            if (ccnt < 512) cands[ccnt++] = xstrdup(cand);
          }
        }
        p = end;
      }
      free(xml);
      if (ccnt > 0) {
        qsort(cands, (size_t)ccnt, sizeof(char*), cmp_cstr_semver_desc);
        for (int i = 0; i < ccnt; i++) {
          if (!strstr(cands[i], "-beta") && !strstr(cands[i], "-alpha")) {
            strncpy(nf_ver, cands[i], sizeof(nf_ver) - 1);
            break;
          }
        }
        if (!nf_ver[0]) strncpy(nf_ver, cands[0], sizeof(nf_ver) - 1);
        for (int i = 0; i < ccnt; i++) free(cands[i]);
      }
    }
    if (!nf_ver[0]) {
      snprintf(err_msg, sizeof(err_msg), "NeoForge no publica versiones para Minecraft %s.", mc_ver);
      goto on_error;
    }

    wchar_t w_nf[96], inst_jar[MAX_PATH];
    utf8_to_wide(nf_ver, w_nf, 96);
    _snwprintf(inst_jar, MAX_PATH, L"%ls\\neoforge-%ls-installer.jar", runtime_dir, w_nf);
    char iurl[512];
    snprintf(iurl, sizeof(iurl),
             "https://maven.neoforged.net/releases/net/neoforged/neoforge/%s/neoforge-%s-installer.jar",
             nf_ver, nf_ver);
    set_pan_statusf("downloading", 82, "Descargando instalador NeoForge %s...", nf_ver);
    if (!http_download_file(hSession, iurl, inst_jar, NULL, err_msg, sizeof(err_msg))) goto on_error;

    size_t zlen = 0;
    uint8_t* zbuf = read_entire_file_w(inst_jar, &zlen);
    PanInstallerInspect ins = {0};
    if (zbuf) {
      pan_zip_extract_memory(zbuf, zlen, inspect_forge_zip_cb, &ins);
      pan_zip_extract_memory(zbuf, zlen, extract_installer_maven_cb, (void*)libs_dir);
      free(zbuf);
    }
    if (!ins.version_id[0]) snprintf(ins.version_id, sizeof(ins.version_id), "neoforge-%s", nf_ver);
    wchar_t w_vid[128], ljson_path[MAX_PATH];
    utf8_to_wide(ins.version_id, w_vid, 128);
    _snwprintf(ljson_path, MAX_PATH, L"%ls\\%ls\\%ls.json", versions_dir, w_vid, w_vid);
    int need_install = !file_exists_nonempty_w(ljson_path);
    if (!need_install) {
      size_t lj_chk_len = 0;
      uint8_t* lj_chk_raw = read_entire_file_w(ljson_path, &lj_chk_len);
      PanJsonValue* lj_chk = lj_chk_raw ? pan_json_parse((const char*)lj_chk_raw, lj_chk_len) : NULL;
      free(lj_chk_raw);
      if (!lj_chk || loader_has_missing_local_libs_w(lj_chk, libs_dir)) need_install = 1;
      pan_json_free(lj_chk);
    }
    if (need_install) {
      wchar_t java_exe[MAX_PATH];
      javaw_to_java_exe(javaw_path, java_exe, MAX_PATH);
      set_pan_statusf("downloading", 84, "Instalando NeoForge %s en tu PC (puede tardar 15-40 s)...", nf_ver);
      if (!run_jar_install_client(java_exe, inst_jar, g_mc.base_dir, err_msg, sizeof(err_msg))) {
        free(ins.install_profile_json);
        free(ins.universal_jar);
        goto on_error;
      }
    }
    free(ins.install_profile_json);
    free(ins.universal_jar);

    size_t lj_len = 0;
    uint8_t* lj_raw = read_entire_file_w(ljson_path, &lj_len);
    loader_json = lj_raw ? pan_json_parse((const char*)lj_raw, lj_len) : NULL;
    free(lj_raw);
    if (!loader_json) {
      snprintf(err_msg, sizeof(err_msg), "No se encontró el manifiesto de NeoForge %s.", nf_ver);
      goto on_error;
    }
    if (!apply_loader_json_libs(hSession, loader_json, libs_dir, &cp_map, main_class, sizeof(main_class),
                                version_name, sizeof(version_name), &extra_jvm, &loader_game, err_msg, sizeof(err_msg))) {
      goto on_error;
    }
    modded_ready = 1;
  }

  /* 7. Modrinth FPS Mods & Dependencies (never install Fabric mods into Vanilla or other loaders) */
  {
    wchar_t managed_path[MAX_PATH];
    _snwprintf(managed_path, MAX_PATH, L"%ls\\pan-managed-mods.json", instance_dir);
    {
      size_t mlen = 0;
      uint8_t* mraw = read_entire_file_w(managed_path, &mlen);
      if (mraw) {
        PanJsonValue* prev = pan_json_parse((const char*)mraw, mlen);
        if (prev && prev->type == PAN_JSON_ARRAY) {
          for (size_t i = 0; i < prev->u.arr.count; i++) {
            const char* old_jar = pan_json_str(prev->u.arr.items[i], NULL);
            if (old_jar && old_jar[0]) {
              wchar_t wold[MAX_PATH], wfull[MAX_PATH];
              utf8_to_wide(old_jar, wold, MAX_PATH);
              _snwprintf(wfull, MAX_PATH, L"%ls\\%ls", mods_dir, wold);
              DeleteFileW(wfull);
            }
          }
        }
        pan_json_free(prev);
        free(mraw);
      }
    }

    const PanJsonValue* emods = pan_json_get(req_json, "enabledModIds");
    size_t mod_req_count = (emods && emods->type == PAN_JSON_ARRAY) ? emods->u.arr.count : 0;
    int can_install_pan_client = 0;
    wchar_t pan_src_resolved[MAX_PATH] = L"";
    {
      wchar_t pan_dst[MAX_PATH], pan_src[MAX_PATH];
      _snwprintf(pan_dst, MAX_PATH, L"%ls\\pan-client.jar", mods_dir);
      _snwprintf(pan_src, MAX_PATH, L"%ls\\app\\assets\\mods\\pan-client.jar", g_mc.base_dir);
      if (file_exists_nonempty_w(pan_src)) {
        wcsncpy(pan_src_resolved, pan_src, MAX_PATH - 1);
        pan_src_resolved[MAX_PATH - 1] = L'\0';
      } else {
        wchar_t exe_path[MAX_PATH];
        if (GetModuleFileNameW(NULL, exe_path, MAX_PATH) > 0) {
          wchar_t* slash = wcsrchr(exe_path, L'\\');
          if (slash) *slash = L'\0';
          _snwprintf(pan_src, MAX_PATH, L"%ls\\app\\assets\\mods\\pan-client.jar", exe_path);
          if (file_exists_nonempty_w(pan_src)) {
            wcsncpy(pan_src_resolved, pan_src, MAX_PATH - 1);
            pan_src_resolved[MAX_PATH - 1] = L'\0';
          }
        }
      }
      DeleteFileW(pan_dst);
      int want_pan_client = 0;
      for (size_t i = 0; i < mod_req_count; i++) {
        if (strcmp(pan_json_str(emods->u.arr.items[i], ""), "pan-client") == 0) {
          want_pan_client = 1;
          break;
        }
      }
      if (modded_ready &&
          (strcmp(loader, "Fabric") == 0 || strcmp(loader, "Quilt") == 0 ||
           strcmp(loader, "NeoForge") == 0 || strcmp(loader, "Forge") == 0) &&
          want_pan_client && pan_src_resolved[0]) {
        can_install_pan_client = 1;
      }
    }
    if (modded_ready && mod_req_count > 0) {
      set_pan_status("downloading", 88, "Preparando stack completo de optimización FPS en Modrinth...", "", 0, NULL, NULL);
      const char* modrinth_loader =
          (strcmp(loader, "Forge") == 0) ? "forge"
          : (strcmp(loader, "NeoForge") == 0) ? "neoforge"
          : (strcmp(loader, "Quilt") == 0) ? "quilt"
          : "fabric";
      int has_sodium = 0;
      for (size_t i = 0; i < mod_req_count; i++) {
        const char* mid = pan_json_str(emods->u.arr.items[i], "");
        if (strcmp(mid, "sodium") == 0 || strcmp(mid, "sodium-extra") == 0 ||
            strcmp(mid, "reeses-sodium-options") == 0 || strcmp(mid, "nvidium") == 0) {
          has_sodium = 1;
        }
      }

      PanStrList queue = {0};
      PanStrList visited_unpinned = {0};
      PanStrList new_managed = {0};
      char res_projs[44][64];
      char res_files[44][256];
      char res_pins[44][64];
      size_t res_cnt = 0;
      if (strcmp(loader, "Fabric") == 0) {
        strlist_add(&queue, "P7dR8mSH");
      }
      for (size_t i = 0; i < mod_req_count; i++) {
        if (strcmp(pan_json_str(emods->u.arr.items[i], ""), "nvidium") == 0) {
          strlist_add(&queue, "SfMw2IZN");
        }
      }
      for (size_t i = 0; i < mod_req_count; i++) {
        const char* mid = pan_json_str(emods->u.arr.items[i], "");
        if (strcmp(mid, "nvidium") == 0 || strcmp(mid, "pan-client") == 0 || strcmp(mid, "optifine") == 0) continue;
        if (strcmp(mid, "vulkanmod") == 0 && has_sodium) continue;
        const char* slug = map_mod_slug(mid);
        if (slug) strlist_add(&queue, canonical_modrinth_id(slug));
      }

      for (size_t qidx = 0; qidx < queue.count && res_cnt < 40; qidx++) {
        char task_buf[256];
        strncpy(task_buf, queue.items[qidx], sizeof(task_buf) - 1);
        task_buf[sizeof(task_buf) - 1] = '\0';
        char* sep = strchr(task_buf, '@');
        const char* ver_id = NULL;
        if (sep) {
          *sep = '\0';
          ver_id = sep + 1;
        }
        const char* canon_proj = canonical_modrinth_id(task_buf);
        int existing_idx = -1;
        for (size_t k = 0; k < res_cnt; k++) {
          if (strcmp(res_projs[k], canon_proj) == 0) { existing_idx = (int)k; break; }
        }
        if (ver_id && ver_id[0]) {
          if (existing_idx >= 0 && strcmp(res_pins[existing_idx], ver_id) == 0) continue;
        } else {
          if (strlist_contains(&visited_unpinned, canon_proj)) continue;
          if (existing_idx >= 0 && res_pins[existing_idx][0]) continue;
        }
        strlist_add(&visited_unpinned, canon_proj);

        char murl[512];
        char tmp_err[256] = {0};
        PanJsonValue* mdata = NULL;
        const PanJsonValue* chosen = NULL;
        if (ver_id && ver_id[0]) {
          snprintf(murl, sizeof(murl), "https://api.modrinth.com/v2/version/%s", ver_id);
          mdata = http_get_json(hSession, murl, tmp_err, sizeof(tmp_err));
          if (mdata && mdata->type == PAN_JSON_OBJECT) {
            chosen = mdata;
          }
        } else {
          struct { const char* proj; const char* ld; } cands[4];
          int cand_cnt = 0;
          cands[cand_cnt].proj = canon_proj;
          cands[cand_cnt].ld = modrinth_loader;
          cand_cnt++;
          if (strcmp(modrinth_loader, "quilt") == 0) {
            cands[cand_cnt].proj = canon_proj;
            cands[cand_cnt].ld = "fabric";
            cand_cnt++;
          } else if (strcmp(modrinth_loader, "forge") == 0 || strcmp(modrinth_loader, "neoforge") == 0) {
            if (strcmp(canon_proj, "AANobbMI") == 0) {
              cands[cand_cnt].proj = "sk9rgfiA";
              cands[cand_cnt].ld = modrinth_loader;
              cand_cnt++;
              if (strcmp(modrinth_loader, "forge") == 0) {
                cands[cand_cnt].proj = "4ZqxOvjD";
                cands[cand_cnt].ld = "forge";
                cand_cnt++;
              }
            } else if (strcmp(canon_proj, "PtjYWJkn") == 0) {
              cands[cand_cnt].proj = "oY2B1pjg";
              cands[cand_cnt].ld = modrinth_loader;
              cand_cnt++;
            } else if (strcmp(canon_proj, "Bh37bMuy") == 0) {
              cands[cand_cnt].proj = "S1tndFDa";
              cands[cand_cnt].ld = modrinth_loader;
              cand_cnt++;
            }
          }
          for (int ci = 0; ci < cand_cnt; ci++) {
            snprintf(murl, sizeof(murl),
                     "https://api.modrinth.com/v2/project/%s/version?game_versions=%%5B%%22%s%%22%%5D&loaders=%%5B%%22%s%%22%%5D",
                     cands[ci].proj, mc_ver, cands[ci].ld);
            mdata = http_get_json(hSession, murl, tmp_err, sizeof(tmp_err));
            if (mdata && mdata->type == PAN_JSON_ARRAY && mdata->u.arr.count > 0) {
              chosen = mdata->u.arr.items[0];
              for (size_t mv = 0; mv < mdata->u.arr.count; mv++) {
                const char* vt = pan_json_str(pan_json_get(mdata->u.arr.items[mv], "version_type"), "");
                if (strcmp(vt, "release") == 0) {
                  chosen = mdata->u.arr.items[mv];
                  break;
                }
              }
              break;
            }
            if (mdata) {
              pan_json_free(mdata);
              mdata = NULL;
            }
          }
        }
        if (chosen) {
          const char* actual_proj = pan_json_str(pan_json_get(chosen, "project_id"), canon_proj);
          strlist_add(&visited_unpinned, actual_proj);
          const PanJsonValue* files = pan_json_get(chosen, "files");
          const PanJsonValue* mfile = NULL;
          if (files && files->type == PAN_JSON_ARRAY && files->u.arr.count > 0) {
            for (size_t f = 0; f < files->u.arr.count; f++) {
              if (pan_json_bool(pan_json_get(files->u.arr.items[f], "primary"), 0)) {
                mfile = files->u.arr.items[f];
                break;
              }
            }
            if (!mfile) mfile = files->u.arr.items[0];
          }
          if (mfile) {
            const char* furl = pan_json_str(pan_json_get(mfile, "url"), NULL);
            const char* raw_fn = pan_json_str(pan_json_get(mfile, "filename"), NULL);
            const char* fsha1 = pan_json_str(pan_json_get(pan_json_get(mfile, "hashes"), "sha1"), "");
            const char* base_fn = raw_fn;
            if (base_fn) {
              const char* sl = strrchr(base_fn, '/');
              if (sl) base_fn = sl + 1;
              const char* bsl = strrchr(base_fn, '\\');
              if (bsl) base_fn = bsl + 1;
            }
            if (furl && base_fn && base_fn[0] && !strstr(base_fn, "..")) {
              int ridx = existing_idx;
              if (ridx < 0) {
                for (size_t k = 0; k < res_cnt; k++) {
                  if (strcmp(res_projs[k], actual_proj) == 0) { ridx = (int)k; break; }
                }
              }
              if (ridx >= 0 && res_files[ridx][0] && strcmp(res_files[ridx], base_fn) != 0) {
                wchar_t wold[256], wold_full[MAX_PATH];
                utf8_to_wide(res_files[ridx], wold, 256);
                _snwprintf(wold_full, MAX_PATH, L"%ls\\%ls", mods_dir, wold);
                DeleteFileW(wold_full);
              }
              wchar_t wfn[256], mdest[MAX_PATH];
              utf8_to_wide(base_fn, wfn, 256);
              _snwprintf(mdest, MAX_PATH, L"%ls\\%ls", mods_dir, wfn);
              if (http_download_file(hSession, furl, mdest, fsha1, tmp_err, sizeof(tmp_err))) {
                if (ridx < 0 && res_cnt < 44) ridx = (int)(res_cnt++);
                if (ridx >= 0) {
                  strncpy(res_projs[ridx], actual_proj, 63); res_projs[ridx][63] = '\0';
                  strncpy(res_files[ridx], base_fn, 255); res_files[ridx][255] = '\0';
                  if (ver_id && ver_id[0]) {
                    strncpy(res_pins[ridx], ver_id, 63); res_pins[ridx][63] = '\0';
                  } else {
                    res_pins[ridx][0] = '\0';
                  }
                }
              }
            }
          }
          const PanJsonValue* deps = pan_json_get(chosen, "dependencies");
          if (deps && deps->type == PAN_JSON_ARRAY) {
            for (size_t d = 0; d < deps->u.arr.count; d++) {
              const PanJsonValue* dep = deps->u.arr.items[d];
              const char* dtype = pan_json_str(pan_json_get(dep, "dependency_type"), "");
              const char* dpid = pan_json_str(pan_json_get(dep, "project_id"), "");
              const char* dvid = pan_json_str(pan_json_get(dep, "version_id"), "");
              if (strcmp(dtype, "required") != 0 || (!dpid[0] && !dvid[0])) continue;
              const char* dep_canon = canonical_modrinth_id(dpid[0] ? dpid : dvid);
              if (dvid[0]) {
                char qitem[256];
                _snprintf(qitem, sizeof(qitem), "%s@%s", dep_canon, dvid);
                strlist_add(&queue, qitem);
              } else if (!strlist_contains(&visited_unpinned, dep_canon)) {
                strlist_add(&queue, dep_canon);
              }
            }
          }
        }
        pan_json_free(mdata);
      }

      if (can_install_pan_client) {
        int has_fapi = (strcmp(loader, "Fabric") != 0);
        for (size_t k = 0; k < res_cnt && !has_fapi; k++) {
          if (strcmp(res_projs[k], "P7dR8mSH") == 0 && res_files[k][0]) {
            has_fapi = 1;
            break;
          }
        }
        if (has_fapi && pan_src_resolved[0]) {
          wchar_t pan_dst[MAX_PATH];
          _snwprintf(pan_dst, MAX_PATH, L"%ls\\pan-client.jar", mods_dir);
          copy_file_w_safe(pan_src_resolved, pan_dst);
        }
      }

      for (size_t k = 0; k < res_cnt; k++) {
        if (res_files[k][0]) strlist_add(&new_managed, res_files[k]);
      }

      char* m_out = (char*)malloc(8192);
      if (m_out) {
        size_t p = 0;
        m_out[p++] = '[';
        for (size_t i = 0; i < new_managed.count && p + 300 < 8192; i++) {
          char sj[512];
          sanitize_json_str(new_managed.items[i], sj, sizeof(sj));
          p += (size_t)_snprintf(m_out + p, 8192 - p, "%s\"%s\"", (i > 0 ? "," : ""), sj);
        }
        m_out[p++] = ']';
        m_out[p] = '\0';
        write_entire_file_w(managed_path, m_out, p);
        free(m_out);
      }

      strlist_free(&queue);
      strlist_free(&visited_unpinned);
      strlist_free(&new_managed);
    } else {
      DeleteFileW(managed_path);
    }

    /* Apply enabled user custom mods from <base_dir>\custom-mods cleanly per instance */
    wchar_t custom_managed_path[MAX_PATH];
    _snwprintf(custom_managed_path, MAX_PATH, L"%ls\\pan-custom-mods.json", instance_dir);
    {
      size_t cmlen = 0;
      uint8_t* cmraw = read_entire_file_w(custom_managed_path, &cmlen);
      if (cmraw) {
        PanJsonValue* prevc = pan_json_parse((const char*)cmraw, cmlen);
        if (prevc && prevc->type == PAN_JSON_ARRAY) {
          for (size_t i = 0; i < prevc->u.arr.count; i++) {
            const char* old_cjar = pan_json_str(prevc->u.arr.items[i], NULL);
            if (old_cjar && old_cjar[0]) {
              wchar_t wold[MAX_PATH], wfull[MAX_PATH];
              utf8_to_wide(old_cjar, wold, MAX_PATH);
              _snwprintf(wfull, MAX_PATH, L"%ls\\%ls", mods_dir, wold);
              DeleteFileW(wfull);
            }
          }
        }
        pan_json_free(prevc);
        free(cmraw);
      }
    }

    const PanJsonValue* cmods = pan_json_get(req_json, "customModFiles");
    size_t cmod_count = (cmods && cmods->type == PAN_JSON_ARRAY) ? cmods->u.arr.count : 0;
    if (modded_ready && cmod_count > 0) {
      wchar_t custom_mods_store[MAX_PATH];
      _snwprintf(custom_mods_store, MAX_PATH, L"%ls\\custom-mods", g_mc.base_dir);
      PanStrList applied_custom = {0};
      for (size_t i = 0; i < cmod_count; i++) {
        const char* raw_fn = pan_json_str(cmods->u.arr.items[i], NULL);
        if (!raw_fn || !raw_fn[0]) continue;
        if (strstr(raw_fn, "..") || strchr(raw_fn, '/') || strchr(raw_fn, '\\')) continue;
        wchar_t wfn[256], csrc[MAX_PATH], cdst[MAX_PATH];
        utf8_to_wide(raw_fn, wfn, 256);
        _snwprintf(csrc, MAX_PATH, L"%ls\\%ls", custom_mods_store, wfn);
        _snwprintf(cdst, MAX_PATH, L"%ls\\%ls", mods_dir, wfn);
        if (file_exists_nonempty_w(csrc) && CopyFileW(csrc, cdst, FALSE)) {
          strlist_add(&applied_custom, raw_fn);
        }
      }
      if (applied_custom.count > 0) {
        char* cm_out = (char*)malloc(16384);
        if (cm_out) {
          size_t p = 0;
          cm_out[p++] = '[';
          for (size_t i = 0; i < applied_custom.count && p + 320 < 16384; i++) {
            char sj[512];
            sanitize_json_str(applied_custom.items[i], sj, sizeof(sj));
            p += (size_t)_snprintf(cm_out + p, 16384 - p, "%s\"%s\"", (i > 0 ? "," : ""), sj);
          }
          cm_out[p++] = ']';
          cm_out[p] = '\0';
          write_entire_file_w(custom_managed_path, cm_out, p);
          free(cm_out);
        }
      } else {
        DeleteFileW(custom_managed_path);
      }
      strlist_free(&applied_custom);
    } else {
      DeleteFileW(custom_managed_path);
    }
  }

  /* 8. Sync shared player profile (servers, language, controls, worlds, resourcepacks) then seed configs & apply video presets non-destructively */
  sync_mc_state_to_instance_w(g_mc.base_dir, instance_dir, shared_dir);
  {
    wchar_t inst_cfg_dir[MAX_PATH], shared_cfg_dir[MAX_PATH], inst_pan_cfg[MAX_PATH], shared_pan_cfg[MAX_PATH];
    _snwprintf(inst_cfg_dir, MAX_PATH, L"%ls\\config", instance_dir);
    _snwprintf(shared_cfg_dir, MAX_PATH, L"%ls\\config", shared_dir);
    ensure_dir_w(inst_cfg_dir);
    ensure_dir_w(shared_cfg_dir);
    _snwprintf(inst_pan_cfg, MAX_PATH, L"%ls\\pan-client.json", inst_cfg_dir);
    _snwprintf(shared_pan_cfg, MAX_PATH, L"%ls\\pan-client.json", shared_cfg_dir);

    const char* apply_mode = pan_json_str(pan_json_get(req_json, "optionsApplyMode"), "init");
    int force_apply = (_stricmp(apply_mode, "apply") == 0);
    const char* req_pan_json = pan_json_str(pan_json_get(req_json, "panClientJson"), NULL);
    static const char* kDefaultPanClientJson =
        "{\"enabled\":true,\"menuKeyCode\":340,\"menuKeyName\":\"key.keyboard.left.shift\","
        "\"particleCulling\":true,\"particleDensityPercent\":35,"
        "\"entityCulling\":true,\"entityMaxDistance\":64,"
        "\"blockEntityCulling\":true,\"blockEntityMaxDistance\":48,"
        "\"fastHudBatching\":true,\"unfocusedFpsCap\":15,"
        "\"showFpsHud\":true,\"showFrametimeHud\":true,\"showCoordsHud\":false,\"toggleSprint\":true}";
    const char* pan_cfg_str = (req_pan_json && req_pan_json[0]) ? req_pan_json : kDefaultPanClientJson;
    if (force_apply || (!file_exists_nonempty_w(inst_pan_cfg) && !file_exists_nonempty_w(shared_pan_cfg))) {
      write_entire_file_w(inst_pan_cfg, pan_cfg_str, strlen(pan_cfg_str));
      write_entire_file_w(shared_pan_cfg, pan_cfg_str, strlen(pan_cfg_str));
    } else {
      sync_shared_file_newest_w(shared_pan_cfg, inst_pan_cfg);
    }

    static const struct { const wchar_t* name; const char* body; } kSeedConfigs[] = {
      {L"sodium-options.json", "{\"quality\":{\"weather_quality\":\"FAST\",\"leaves_quality\":\"FAST\",\"enable_vignette\":false},\"performance\":{\"chunk_builder_threads\":0,\"always_defer_chunk_updates\":true,\"animate_only_visible_textures\":true,\"use_entity_culling\":true,\"use_fog_occlusion\":true,\"use_block_face_culling\":true},\"advanced\":{\"enable_memory_tracing\":false,\"use_advanced_staging_buffers\":true,\"cpu_render_ahead_limit\":3}}"},
      {L"entityculling.json", "{\"configVersion\":5,\"renderNametagsThroughWalls\":true,\"tracingDistance\":128,\"sleepDelay\":10,\"hitboxLimit\":50}"},
      {L"immediatelyfast.json", "{\"font_atlas_resizing\":true,\"map_atlas_generation\":true,\"hud_batching\":true,\"fast_text_lookup\":true}"}
    };
    for (size_t sc = 0; sc < sizeof(kSeedConfigs) / sizeof(kSeedConfigs[0]); sc++) {
      wchar_t cfg_dest[MAX_PATH];
      _snwprintf(cfg_dest, MAX_PATH, L"%ls\\%ls", inst_cfg_dir, kSeedConfigs[sc].name);
      if (!file_exists_nonempty_w(cfg_dest)) {
        write_entire_file_w(cfg_dest, kSeedConfigs[sc].body, strlen(kSeedConfigs[sc].body));
      }
    }

    wchar_t opt_path[MAX_PATH], shared_init_flag[MAX_PATH];
    _snwprintf(opt_path, MAX_PATH, L"%ls\\options.txt", instance_dir);
    opt_path[MAX_PATH - 1] = L'\0';
    _snwprintf(shared_init_flag, MAX_PATH, L"%ls\\pan-options-initialized.flag", shared_dir);
    shared_init_flag[MAX_PATH - 1] = L'\0';
    int should_apply_opts = force_apply || !file_exists_nonempty_w(opt_path) || !file_exists_nonempty_w(shared_init_flag);
    const char* opt_txt = pan_json_str(pan_json_get(req_json, "optionsTxt"), NULL);
    if (opt_txt && opt_txt[0] && should_apply_opts) {
      merge_options_txt_w(opt_path, opt_txt);
      write_entire_file_w(shared_init_flag, "1", 1);
    }
    const PanJsonValue* rpacks = pan_json_get(req_json, "enabledResourcePacks");
    const PanJsonValue* incompat_rpacks = pan_json_get(req_json, "incompatibleResourcePacks");
    if (rpacks && rpacks->type == PAN_JSON_ARRAY) {
      merge_resource_packs_w(opt_path, rpacks, incompat_rpacks, mc_ver);
    }
    if (file_exists_nonempty_w(opt_path)) {
      wchar_t shared_opt[MAX_PATH];
      _snwprintf(shared_opt, MAX_PATH, L"%ls\\options.txt", shared_dir);
      copy_file_w_safe(opt_path, shared_opt);
    }
  }

  /* 9. Build Classpath & JVM Arguments */
  set_pan_statusf("launching", 93, "Configurando JVM y argumentos de Minecraft %s (%s)...", mc_ver, loader);
  char* classpath = NULL;
  {
    char client_utf8[MAX_PATH * 3];
    wide_to_utf8(client_jar, client_utf8, sizeof(client_utf8));
    size_t cp_cap = 32768;
    size_t cp_len = 0;
    classpath = (char*)malloc(cp_cap);
    if (!classpath) {
      snprintf(err_msg, sizeof(err_msg), "Sin memoria para classpath.");
      goto on_error;
    }
    for (size_t i = 0; i < cp_map.count; i++) {
      char item_u8[MAX_PATH * 3];
      wide_to_utf8(cp_map.items[i].val, item_u8, sizeof(item_u8));
      size_t ilen = strlen(item_u8);
      if (cp_len + ilen + 8 >= cp_cap) {
        cp_cap *= 2;
        char* ncp = (char*)realloc(classpath, cp_cap);
        if (!ncp) {
          free(classpath);
          snprintf(err_msg, sizeof(err_msg), "Sin memoria ampliando classpath.");
          goto on_error;
        }
        classpath = ncp;
      }
      memcpy(classpath + cp_len, item_u8, ilen);
      cp_len += ilen;
      classpath[cp_len++] = ';';
    }
    int skip_vanilla_client_cp =
        (strstr(main_class, "BootstrapLauncher") != NULL) ||
        (strstr(main_class, "ForgeBootstrap") != NULL) ||
        (strstr(main_class, "fml.startup.") != NULL);
    if (!skip_vanilla_client_cp) {
      size_t clen = strlen(client_utf8);
      if (cp_len + clen + 4 >= cp_cap) {
        cp_cap = cp_len + clen + 16;
        char* ncp = (char*)realloc(classpath, cp_cap);
        if (!ncp) {
          free(classpath);
          snprintf(err_msg, sizeof(err_msg), "Sin memoria ampliando classpath.");
          goto on_error;
        }
        classpath = ncp;
      }
      memcpy(classpath + cp_len, client_utf8, clen);
      cp_len += clen;
    } else if (cp_len > 0 && classpath[cp_len - 1] == ';') {
      cp_len--;
    }
    classpath[cp_len] = '\0';
  }

  MEMORYSTATUSEX ms;
  ms.dwLength = sizeof(ms);
  int total_ram_mb = 8192;
  if (GlobalMemoryStatusEx(&ms)) {
    total_ram_mb = (int)(ms.ullTotalPhys / (1024ULL * 1024ULL));
  }
  int max_safe_mb = (total_ram_mb * 65) / 100;
  if (max_safe_mb < 1536) max_safe_mb = 1536;
  double req_gb = pan_json_num(pan_json_get(req_json, "ramGb"), 4.0);
  int req_mb = (int)(req_gb * 1024.0 + 0.5);
  if (req_mb < 1024) req_mb = 1024;
  int ram_mb = req_mb < max_safe_mb ? req_mb : max_safe_mb;
  int xms_mb = ram_mb < 1024 ? ram_mb : 1024;

  char xms_arg[64], xmx_arg[64];
  snprintf(xms_arg, sizeof(xms_arg), "-Xms%dM", xms_mb);
  snprintf(xmx_arg, sizeof(xmx_arg), "-Xmx%dM", ram_mb);
  strlist_add(&all_args, xms_arg);
  strlist_add(&all_args, xmx_arg);

  const char* gc_choice = pan_json_str(pan_json_get(req_json, "gc"), "ZGC");
  int using_zgc = (strcmp(gc_choice, "ZGC") == 0 && java_major >= 21);
  if (using_zgc) {
    strlist_add(&all_args, "-XX:+UseZGC");
    if (java_major < 24) {
      strlist_add(&all_args, "-XX:+ZGenerational");
    }
  } else if (strcmp(gc_choice, "Shenandoah") == 0 && java_major >= 17) {
    strlist_add(&all_args, "-XX:+UseShenandoahGC");
  } else {
    strlist_add(&all_args, "-XX:+UseG1GC");
    strlist_add(&all_args, "-XX:+UnlockExperimentalVMOptions");
    strlist_add(&all_args, "-XX:G1NewSizePercent=20");
    strlist_add(&all_args, "-XX:G1ReservePercent=20");
    strlist_add(&all_args, "-XX:MaxGCPauseMillis=35");
    strlist_add(&all_args, ram_mb <= 2048 ? "-XX:G1HeapRegionSize=16M" : "-XX:G1HeapRegionSize=32M");
  }

  if (pan_json_bool(pan_json_get(req_json, "alwaysPreTouch"), 0) && !using_zgc) {
    strlist_add(&all_args, "-XX:+AlwaysPreTouch");
  }
  if (pan_json_bool(pan_json_get(req_json, "stringDeduplication"), 0) && !using_zgc) {
    strlist_add(&all_args, "-XX:+UseStringDeduplication");
  }
  int pthreads = (int)pan_json_num(pan_json_get(req_json, "parallelThreads"), 4);
  if (pthreads < 1) pthreads = 1;
  if (pthreads > 8) pthreads = 8;
  {
    char pt_arg[64];
    snprintf(pt_arg, sizeof(pt_arg), "-XX:ConcGCThreads=%d", pthreads);
    strlist_add(&all_args, pt_arg);
  }
  strlist_add(&all_args, "-XX:+ExplicitGCInvokesConcurrent");
  strlist_add(&all_args, "-XX:+PerfDisableSharedMem");
  strlist_add(&all_args, "-Djdk.nio.maxCachedBufferSize=262144");

  {
    char buf[2048];
    snprintf(buf, sizeof(buf), "-Djava.library.path=%s;%s\\java", natives_utf8, natives_utf8);
    strlist_add(&all_args, buf);
    snprintf(buf, sizeof(buf), "-Dorg.lwjgl.librarypath=%s", natives_utf8);
    strlist_add(&all_args, buf);
    snprintf(buf, sizeof(buf), "-Djna.tmpdir=%s\\jna", natives_utf8);
    strlist_add(&all_args, buf);
    snprintf(buf, sizeof(buf), "-Dorg.lwjgl.system.SharedLibraryExtractPath=%s\\lwjgl", natives_utf8);
    strlist_add(&all_args, buf);
    snprintf(buf, sizeof(buf), "-Dio.netty.native.workdir=%s\\netty", natives_utf8);
    strlist_add(&all_args, buf);
  }
  strlist_add(&all_args, "-Dminecraft.launcher.brand=Pan-Launcher");
  strlist_add(&all_args, "-Dminecraft.launcher.version=2.3");

  const PanJsonValue* mc_jvm = pan_json_get(pan_json_get(mc_json, "arguments"), "jvm");
  if (mc_jvm && mc_jvm->type == PAN_JSON_ARRAY) {
    for (size_t i = 0; i < mc_jvm->u.arr.count; i++) {
      const PanJsonValue* node = mc_jvm->u.arr.items[i];
      const char* single = (node->type == PAN_JSON_STRING) ? node->u.str : NULL;
      const PanJsonValue* vals = NULL;
      if (!single && node->type == PAN_JSON_OBJECT && test_mojang_rules(pan_json_get(node, "rules"))) {
        vals = pan_json_get(node, "value");
        if (vals && vals->type == PAN_JSON_STRING) single = vals->u.str;
      }
      size_t vcount = (vals && vals->type == PAN_JSON_ARRAY) ? vals->u.arr.count : (single ? 1 : 0);
      for (size_t v = 0; v < vcount; v++) {
        const char* item = single ? single : pan_json_str(vals->u.arr.items[v], NULL);
        if (!item || !item[0]) continue;
        if (strcmp(item, "-cp") == 0 || strcmp(item, "${classpath}") == 0) continue;
        if (strncmp(item, "-Djava.library.path=", 20) == 0 ||
            strncmp(item, "-Djna.tmpdir=", 13) == 0 ||
            strncmp(item, "-Dorg.lwjgl.system.SharedLibraryExtractPath=", 44) == 0 ||
            strncmp(item, "-Dio.netty.native.workdir=", 26) == 0 ||
            strncmp(item, "-Dminecraft.launcher.", 21) == 0) continue;
        char* b1 = (char*)malloc(8192);
        char* b2 = (char*)malloc(8192);
        if (b1 && b2) {
          str_replace_all(item, "${natives_directory}", natives_utf8, b1, 8192);
          str_replace_all(b1, "${library_directory}", libs_utf8, b2, 8192);
          str_replace_all(b2, "${classpath_separator}", ";", b1, 8192);
          str_replace_all(b1, "${launcher_name}", "Pan-Launcher", b2, 8192);
          str_replace_all(b2, "${launcher_version}", "2.3", b1, 8192);
          str_replace_all(b1, "${version_name}", version_name, b2, 8192);
          if (b2[0]) strlist_add(&all_args, b2);
        }
        free(b1);
        free(b2);
      }
    }
  }

  for (size_t i = 0; i < extra_jvm.count; i++) {
    const char* ej = extra_jvm.items[i];
    if (strcmp(ej, "-cp") == 0 || strcmp(ej, "${classpath}") == 0) continue;
    char* b1 = (char*)malloc(8192);
    char* b2 = (char*)malloc(8192);
    if (b1 && b2) {
      str_replace_all(ej, "${natives_directory}", natives_utf8, b1, 8192);
      str_replace_all(b1, "${library_directory}", libs_utf8, b2, 8192);
      str_replace_all(b2, "${classpath_separator}", ";", b1, 8192);
      str_replace_all(b1, "${launcher_name}", "Pan-Launcher", b2, 8192);
      str_replace_all(b2, "${launcher_version}", "2.3", b1, 8192);
      str_replace_all(b1, "${version_name}", version_name, b2, 8192);
      if (b2[0]) strlist_add(&all_args, b2);
    }
    free(b1);
    free(b2);
  }

  const char* custom_args = pan_json_str(pan_json_get(req_json, "customArgs"), "");
  if (custom_args[0]) {
    char* copy = xstrdup(custom_args);
    char* ctx = NULL;
    for (char* tok = strtok_s(copy, " ", &ctx); tok; tok = strtok_s(NULL, " ", &ctx)) {
      if (tok[0]) strlist_add(&all_args, tok);
    }
    free(copy);
  }

  strlist_add(&all_args, "-cp");
  strlist_add(&all_args, classpath);
  free(classpath);
  classpath = NULL;

  strlist_add(&all_args, main_class);

  /* Game Arguments */
  const char* player_name = pan_json_str(pan_json_get(req_json, "username"), "PanWarrior");
  if (!player_name[0]) player_name = "PanWarrior";
  const char* acc_type = pan_json_str(pan_json_get(req_json, "accountType"), "offline");
  char player_uuid[48];
  if (strcmp(acc_type, "offline") == 0) {
    compute_offline_uuid(player_name, player_uuid);
  } else {
    const char* ruuid = pan_json_str(pan_json_get(req_json, "uuid"), "");
    size_t u = 0;
    for (size_t i = 0; ruuid[i] && u + 1 < sizeof(player_uuid); i++) {
      if (ruuid[i] != '-') player_uuid[u++] = ruuid[i];
    }
    player_uuid[u] = '\0';
    if (!player_uuid[0]) compute_offline_uuid(player_name, player_uuid);
  }

  PanStrList raw_tokens = {0};
  const PanJsonValue* mc_game = pan_json_get(pan_json_get(mc_json, "arguments"), "game");
  if (mc_game && mc_game->type == PAN_JSON_ARRAY) {
    for (size_t i = 0; i < mc_game->u.arr.count; i++) {
      const char* s = pan_json_str(mc_game->u.arr.items[i], NULL);
      if (s) strlist_add(&raw_tokens, s);
    }
    for (size_t i = 0; i < loader_game.count; i++) {
      strlist_add(&raw_tokens, loader_game.items[i]);
    }
  } else {
    if (loader_game.count > 0) {
      for (size_t i = 0; i < loader_game.count; i++) {
        strlist_add(&raw_tokens, loader_game.items[i]);
      }
    } else {
      const char* legacy = pan_json_str(pan_json_get(mc_json, "minecraftArguments"), NULL);
      if (legacy) {
        char* copy = xstrdup(legacy);
        char* ctx = NULL;
        for (char* tok = strtok_s(copy, " ", &ctx); tok; tok = strtok_s(NULL, " ", &ctx)) {
          if (tok[0]) strlist_add(&raw_tokens, tok);
        }
        free(copy);
      }
    }
  }

  const char* req_tok = pan_json_str(pan_json_get(req_json, "accessToken"), "");
  const char* req_xuid = pan_json_str(pan_json_get(req_json, "xuid"), "");
  int is_offline = (strcmp(acc_type, "offline") == 0);
  const char* access_tok = (!is_offline && req_tok[0]) ? req_tok : "0";
  const char* xuid_str = (!is_offline && req_xuid[0]) ? req_xuid : "0";
  const char* user_type_str = (!is_offline && req_tok[0] && strcmp(req_tok, "0") != 0) ? "msa" : "legacy";

  for (size_t i = 0; i < raw_tokens.count; i++) {
    char* a = (char*)malloc(4096);
    char* b = (char*)malloc(4096);
    if (!a || !b) {
      free(a);
      free(b);
      strlist_add(&all_args, raw_tokens.items[i]);
      continue;
    }
    strncpy(a, raw_tokens.items[i], 4095);
    a[4095] = '\0';
    str_replace_all(a, "${auth_player_name}", player_name, b, 4096);
    str_replace_all(b, "${version_name}", version_name, a, 4096);
    str_replace_all(a, "${game_directory}", inst_dir_utf8, b, 4096);
    str_replace_all(b, "${assets_root}", assets_utf8, a, 4096);
    str_replace_all(a, "${assets_index_name}", asset_id, b, 4096);
    str_replace_all(b, "${auth_uuid}", player_uuid, a, 4096);
    str_replace_all(a, "${auth_access_token}", access_tok, b, 4096);
    str_replace_all(b, "${auth_session}", access_tok, a, 4096);
    str_replace_all(a, "${clientid}", "0", b, 4096);
    str_replace_all(b, "${auth_xuid}", xuid_str, a, 4096);
    str_replace_all(a, "${user_type}", user_type_str, b, 4096);
    str_replace_all(b, "${version_type}", "Pan-Launcher", a, 4096);
    str_replace_all(a, "${user_properties}", "{}", b, 4096);
    strlist_add(&all_args, b);
    free(a);
    free(b);
  }
  strlist_free(&raw_tokens);

  const char* srv_addr = pan_json_str(pan_json_get(req_json, "serverAddress"), NULL);
  if (srv_addr && srv_addr[0]) {
    char shost[256] = {0}, sport[32] = "25565";
    const char* colon = strchr(srv_addr, ':');
    if (colon) {
      size_t hlen = (size_t)(colon - srv_addr);
      if (hlen >= sizeof(shost)) hlen = sizeof(shost) - 1;
      memcpy(shost, srv_addr, hlen);
      shost[hlen] = '\0';
      if (colon[1]) strncpy(sport, colon + 1, sizeof(sport) - 1);
    } else {
      strncpy(shost, srv_addr, sizeof(shost) - 1);
    }
    if (mc_game && mc_game->type == PAN_JSON_ARRAY) {
      char hp[300];
      snprintf(hp, sizeof(hp), "%s:%s", shost, sport);
      strlist_add(&all_args, "--quickPlayMultiplayer");
      strlist_add(&all_args, hp);
    } else {
      strlist_add(&all_args, "--server");
      strlist_add(&all_args, shost);
      strlist_add(&all_args, "--port");
      strlist_add(&all_args, sport);
    }
  }

  /* 10. Spawn javaw.exe cleanly with stdout/stderr log capture */
  set_pan_statusf("launching", 97, "Abriendo ventana real de Minecraft Java (%s)...", mc_ver);

  wchar_t out_log[MAX_PATH], err_log[MAX_PATH];
  _snwprintf(out_log, MAX_PATH, L"%ls\\latest-stdout.log", instance_dir);
  _snwprintf(err_log, MAX_PATH, L"%ls\\latest-stderr.log", instance_dir);
  DeleteFileW(out_log);
  DeleteFileW(err_log);

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE hOut = CreateFileW(out_log, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                            &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  HANDLE hErr = CreateFileW(err_log, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                            &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);

  wchar_t w_cmdline[32768] = {0};
  if (java_major >= 17) {
    wchar_t arg_file[MAX_PATH];
    _snwprintf(arg_file, MAX_PATH, L"%ls\\jvm-args.txt", instance_dir);
    char* af_body = build_quoted_argfile(&all_args);
    if (!af_body || !write_entire_file_w(arg_file, af_body, strlen(af_body))) {
      free(af_body);
      if (hOut != INVALID_HANDLE_VALUE) CloseHandle(hOut);
      if (hErr != INVALID_HANDLE_VALUE) CloseHandle(hErr);
      snprintf(err_msg, sizeof(err_msg), "No se pudo escribir jvm-args.txt.");
      goto on_error;
    }
    free(af_body);
    _snwprintf(w_cmdline, 32768, L"\"%ls\" \"@%ls\"", javaw_path, arg_file);
  } else {
    char* cmd_u8 = build_win32_cmdline(javaw_path, &all_args);
    if (!cmd_u8) {
      if (hOut != INVALID_HANDLE_VALUE) CloseHandle(hOut);
      if (hErr != INVALID_HANDLE_VALUE) CloseHandle(hErr);
      snprintf(err_msg, sizeof(err_msg), "Sin memoria construyendo argumentos de Java.");
      goto on_error;
    }
    utf8_to_wide(cmd_u8, w_cmdline, 32768);
    free(cmd_u8);
  }

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdOutput = (hOut != INVALID_HANDLE_VALUE) ? hOut : GetStdHandle(STD_OUTPUT_HANDLE);
  si.hStdError = (hErr != INVALID_HANDLE_VALUE) ? hErr : GetStdHandle(STD_ERROR_HANDLE);
  si.hStdInput = INVALID_HANDLE_VALUE;

  BOOL created = CreateProcessW(
      javaw_path, w_cmdline, NULL, NULL, TRUE,
      CREATE_NO_WINDOW, NULL, instance_dir, &si, &pi);

  if (hOut != INVALID_HANDLE_VALUE) CloseHandle(hOut);
  if (hErr != INVALID_HANDLE_VALUE) CloseHandle(hErr);

  if (!created) {
    snprintf(err_msg, sizeof(err_msg), "Windows no pudo iniciar javaw.exe (código %lu).", GetLastError());
    goto on_error;
  }

  DWORD wait_res = WaitForSingleObject(pi.hProcess, 3500);
  if (wait_res == WAIT_OBJECT_0) {
    DWORD exit_code = 0;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    sync_mc_state_back_w(instance_dir, shared_dir);

    char tail[1500] = {0};
    read_log_tail_safe(err_log, tail, sizeof(tail));
    if (!tail[0]) read_log_tail_safe(out_log, tail, sizeof(tail));
    if (!tail[0]) {
      wchar_t mc_log[MAX_PATH];
      _snwprintf(mc_log, MAX_PATH, L"%ls\\logs\\latest.log", instance_dir);
      read_log_tail_safe(mc_log, tail, sizeof(tail));
    }
    snprintf(err_msg, sizeof(err_msg), "Minecraft se cerró al iniciar (código %lu). %s",
             (unsigned long)exit_code, tail);
    goto on_error;
  }

  EnterCriticalSection(&g_mc.cs);
  g_mc.child_process = pi.hProcess;
  LeaveCriticalSection(&g_mc.cs);

  set_pan_status("running", 100, "¡Minecraft Java ejecutándose en tu PC!", "", pi.dwProcessId, mc_ver, inst_dir_utf8);
  InterlockedExchange(&g_mc.launching, 0);

  /* Wait in background for game session completion */
  WaitForSingleObject(pi.hProcess, INFINITE);
  sync_mc_state_back_w(instance_dir, shared_dir);
  {
    DWORD exit_code = 0;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    EnterCriticalSection(&g_mc.cs);
    int still_same = (g_mc.pid == pi.dwProcessId);
    if (g_mc.child_process == pi.hProcess) g_mc.child_process = NULL;
    LeaveCriticalSection(&g_mc.cs);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    if (still_same && !g_mc.stop_requested && !g_mc.user_stopped) {
      if (exit_code != 0) {
        char crash_tail[1500] = {0};
        find_crash_tail_w(instance_dir, err_log, out_log, crash_tail, sizeof(crash_tail));
        char crash_msg[2048];
        snprintf(crash_msg, sizeof(crash_msg), "Minecraft se cerró inesperadamente (código %lu). %s",
                 (unsigned long)exit_code, crash_tail);
        set_pan_status("error", 100, "Minecraft se cerró inesperadamente", crash_msg, 0, mc_ver, inst_dir_utf8);
      } else {
        set_pan_status("finished", 100, "Sesión de Minecraft Java finalizada", "", 0, NULL, NULL);
      }
      if (should_reopen && g_mc.reopen_ui_cb) {
        g_mc.reopen_ui_cb();
      }
    }
  }
  goto cleanup;

on_error:
  set_pan_status("error", 100, "No se pudo iniciar Minecraft Java", err_msg, 0, mc_ver, inst_dir_utf8);
  InterlockedExchange(&g_mc.launching, 0);

cleanup:
  if (hSession) WinHttpCloseHandle(hSession);
  pan_json_free(req_json);
  pan_json_free(mc_json);
  pan_json_free(loader_json);
  pan_json_free(asset_idx_json);
  cpmap_free(&cp_map);
  strlist_free(&extra_jvm);
  strlist_free(&loader_game);
  strlist_free(&all_args);
  return 0;
}

int pan_mc_start_launch(const char* req_json, size_t req_len, char* err_out, size_t err_cap) {
  if (!req_json || req_len == 0) {
    if (err_out) _snprintf(err_out, err_cap, "Falta configuración de lanzamiento");
    return 0;
  }

  if (InterlockedCompareExchange(&g_mc.launching, 1, 0) != 0) {
    /* Already preparing/downloading */
    return 1;
  }

  InterlockedExchange(&g_mc.user_stopped, 0);

  char* copy = (char*)malloc(req_len + 1);
  if (!copy) {
    InterlockedExchange(&g_mc.launching, 0);
    if (err_out) _snprintf(err_out, err_cap, "Sin memoria disponible");
    return 0;
  }
  memcpy(copy, req_json, req_len);
  copy[req_len] = '\0';

  EnterCriticalSection(&g_mc.cs);
  g_mc.log_count = 0;
  free(g_mc.pending_req_json);
  g_mc.pending_req_json = copy;
  g_mc.pending_req_len = req_len;
  LeaveCriticalSection(&g_mc.cs);

  set_pan_status("preparing", 4, "Iniciando motor nativo de Minecraft Java...", "", 0, "", "");

  HANDLE hT = CreateThread(NULL, 0, LaunchWorkerThread, NULL, 0, NULL);
  if (!hT) {
    InterlockedExchange(&g_mc.launching, 0);
    if (err_out) _snprintf(err_out, err_cap, "No se pudo crear el hilo de lanzamiento");
    return 0;
  }
  CloseHandle(hT);
  return 1;
}

int pan_mc_stop(void) {
  if (!g_mc.initialized) return 0;
  InterlockedExchange(&g_mc.user_stopped, 1);
  EnterCriticalSection(&g_mc.cs);
  HANDLE hp = g_mc.child_process;
  if (hp) TerminateProcess(hp, 0);
  g_mc.child_process = NULL;
  LeaveCriticalSection(&g_mc.cs);
  set_pan_status("finished", 100, "Sesión detenida por el usuario", "", 0, NULL, NULL);
  InterlockedExchange(&g_mc.launching, 0);
  return 1;
}

void pan_mc_shutdown(void) {
  InterlockedExchange(&g_mc.stop_requested, 1);
}

int pan_mc_loader_catalog_json(const char* loader, const char* mc_ver, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 128) return 0;
  char low[32] = {0};
  for (size_t i = 0; loader && loader[i] && i + 1 < sizeof(low); i++) {
    low[i] = (char)tolower((unsigned char)loader[i]);
  }
  const char* gv = (mc_ver && mc_ver[0]) ? mc_ver : "1.21.4";
  char esc_ld[64], esc_gv[96];
  sanitize_json_str(low, esc_ld, sizeof(esc_ld));
  sanitize_json_str(gv, esc_gv, sizeof(esc_gv));

  HINTERNET hSession = create_winhttp_session();
  if (!hSession) {
    _snprintf(out_buf, out_cap,
              "{\"items\":[],\"loader\":\"%s\",\"gameVersion\":\"%s\",\"stale\":true,\"supported\":false,\"warning\":\"Sin acceso a WinHTTP para consultar el catálogo oficial.\"}",
              esc_ld, esc_gv);
    return 0;
  }

  size_t pos = (size_t)_snprintf(out_buf, out_cap, "{\"items\":[");
  int count = 0;
  int ok = 0;
  int supported = 0;
  char warning[256] = {0};
  char tmp_err[128] = {0};

  if (strcmp(low, "fabric") == 0 || strcmp(low, "quilt") == 0) {
    char url[320];
    if (strcmp(low, "fabric") == 0) {
      snprintf(url, sizeof(url), "https://meta.fabricmc.net/v2/versions/loader/%s", gv);
    } else {
      snprintf(url, sizeof(url), "https://meta.quiltmc.org/v3/versions/loader/%s", gv);
    }
    DWORD sc = 0;
    PanJsonValue* arr = http_get_json_status(hSession, url, &sc, tmp_err, sizeof(tmp_err));
    if (arr && arr->type == PAN_JSON_ARRAY) {
      ok = 1;
      int want_stable_pass = (strcmp(low, "fabric") == 0) ? 1 : 0;
      int need_j25 = (want_stable_pass && needs_java25_mc_c(gv)) ? 1 : 0;
      int use_min = 0;
      if (need_j25) {
        for (size_t i = 0; i < arr->u.arr.count; i++) {
          const char* v = pan_json_str(pan_json_get(pan_json_get(arr->u.arr.items[i], "loader"), "version"), "");
          if (v[0] && is_fabric_at_least_c(v, 0, 19, 5)) { use_min = 195; break; }
        }
        if (!use_min) {
          for (size_t i = 0; i < arr->u.arr.count; i++) {
            const char* v = pan_json_str(pan_json_get(pan_json_get(arr->u.arr.items[i], "loader"), "version"), "");
            if (v[0] && is_fabric_at_least_c(v, 0, 18, 4)) { use_min = 184; break; }
          }
        }
      }
      int passes = want_stable_pass ? 2 : 1;
      for (int pass = 0; pass < passes; pass++) {
        for (size_t i = 0; i < arr->u.arr.count && count < 60 && pos + 256 < out_cap; i++) {
          const PanJsonValue* lnode = pan_json_get(arr->u.arr.items[i], "loader");
          const char* ver = pan_json_str(pan_json_get(lnode, "version"), "");
          if (!ver[0]) continue;
          if (use_min == 195 && !is_fabric_at_least_c(ver, 0, 19, 5)) continue;
          if (use_min == 184 && !is_fabric_at_least_c(ver, 0, 18, 4)) continue;
          int stable = (strcmp(low, "fabric") == 0)
              ? pan_json_bool(pan_json_get(lnode, "stable"), 0)
              : (!strstr(ver, "-beta") && !strstr(ver, "-alpha"));
          if (want_stable_pass && ((pass == 0 && !stable) || (pass == 1 && stable))) continue;
          char ev[128];
          sanitize_json_str(ver, ev, sizeof(ev));
          pos += (size_t)_snprintf(
              out_buf + pos, out_cap - pos,
              "%s{\"id\":\"%s\",\"label\":\"%s\",\"stable\":%s}",
              count > 0 ? "," : "", ev, ev, stable ? "true" : "false");
          count++;
        }
      }
      supported = (count > 0);
      if (!supported) {
        snprintf(warning, sizeof(warning), "%s no publica compilaciones oficiales para Minecraft %s.",
                 strcmp(low, "fabric") == 0 ? "Fabric" : "Quilt", gv);
      }
    } else if (sc == 400 || sc == 404) {
      ok = 1;
      supported = 0;
      snprintf(warning, sizeof(warning), "%s no publica compilaciones oficiales para Minecraft %s.",
               strcmp(low, "fabric") == 0 ? "Fabric" : "Quilt", gv);
    } else {
      snprintf(warning, sizeof(warning), "No se pudo conectar al catálogo oficial de %s (%s).",
               strcmp(low, "fabric") == 0 ? "Fabric" : "Quilt", tmp_err[0] ? tmp_err : "sin respuesta");
    }
    pan_json_free(arr);
  } else if (strcmp(low, "forge") == 0) {
    size_t xlen = 0;
    DWORD sc = 0;
    char* xml = http_get_text_status(hSession, "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml",
                                     &xlen, &sc, tmp_err, sizeof(tmp_err));
    if (xml) {
      ok = 1;
      char prefix[80];
      snprintf(prefix, sizeof(prefix), "%s-", gv);
      size_t plen = strlen(prefix);
      char* matches[512];
      int mcnt = 0;
      const char* p = xml;
      while ((p = strstr(p, "<version>")) != NULL) {
        p += 9;
        const char* end = strstr(p, "</version>");
        if (!end) break;
        size_t vlen = (size_t)(end - p);
        if (vlen > plen && vlen < 120 && strncmp(p, prefix, plen) == 0) {
          char sub[120];
          memcpy(sub, p + plen, vlen - plen);
          sub[vlen - plen] = '\0';
          if (mcnt < 512) matches[mcnt++] = xstrdup(sub);
        }
        p = end;
      }
      if (mcnt > 0) qsort(matches, (size_t)mcnt, sizeof(char*), cmp_cstr_semver_desc);
      for (int i = 0; i < mcnt && count < 60 && pos + 256 < out_cap; i++) {
        if (!matches[i]) continue;
        char ev[128];
        sanitize_json_str(matches[i], ev, sizeof(ev));
        pos += (size_t)_snprintf(
            out_buf + pos, out_cap - pos,
            "%s{\"id\":\"%s\",\"label\":\"%s\",\"stable\":%s}",
            count > 0 ? "," : "", ev, ev, (i == 0) ? "true" : "false");
        count++;
      }
      for (int i = 0; i < mcnt; i++) free(matches[i]);
      free(xml);
      supported = (count > 0);
      if (!supported) {
        snprintf(warning, sizeof(warning), "Forge no publica compilaciones oficiales para Minecraft %s.", gv);
      }
    } else {
      snprintf(warning, sizeof(warning), "No se pudo conectar al catálogo oficial de Forge (%s).",
               tmp_err[0] ? tmp_err : "sin respuesta");
    }
  } else if (strcmp(low, "neoforge") == 0) {
    size_t xlen = 0;
    DWORD sc = 0;
    char* xml = http_get_text_status(hSession, "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml",
                                     &xlen, &sc, tmp_err, sizeof(tmp_err));
    if (xml) {
      ok = 1;
      char k1[64], k2[64];
      if (strncmp(gv, "1.", 2) == 0) snprintf(k1, sizeof(k1), "%s.", gv + 2);
      else snprintf(k1, sizeof(k1), "%s.", gv);
      snprintf(k2, sizeof(k2), "%s.", gv);
      char* matches[512];
      int mcnt = 0;
      const char* p = xml;
      while ((p = strstr(p, "<version>")) != NULL) {
        p += 9;
        const char* end = strstr(p, "</version>");
        if (!end) break;
        size_t vlen = (size_t)(end - p);
        if (vlen > 0 && vlen < 96) {
          char cand[96];
          memcpy(cand, p, vlen);
          cand[vlen] = '\0';
          if (strncmp(cand, k1, strlen(k1)) == 0 || strncmp(cand, k2, strlen(k2)) == 0) {
            if (mcnt < 512) matches[mcnt++] = xstrdup(cand);
          }
        }
        p = end;
      }
      if (mcnt > 0) qsort(matches, (size_t)mcnt, sizeof(char*), cmp_cstr_semver_desc);
      for (int i = 0; i < mcnt && count < 60 && pos + 256 < out_cap; i++) {
        if (!matches[i]) continue;
        int stable = !strstr(matches[i], "-beta") && !strstr(matches[i], "-alpha");
        char ev[128];
        sanitize_json_str(matches[i], ev, sizeof(ev));
        pos += (size_t)_snprintf(
            out_buf + pos, out_cap - pos,
            "%s{\"id\":\"%s\",\"label\":\"%s\",\"stable\":%s}",
            count > 0 ? "," : "", ev, ev, stable ? "true" : "false");
        count++;
      }
      for (int i = 0; i < mcnt; i++) free(matches[i]);
      free(xml);
      supported = (count > 0);
      if (!supported) {
        snprintf(warning, sizeof(warning), "NeoForge no publica compilaciones oficiales para Minecraft %s.", gv);
      }
    } else {
      snprintf(warning, sizeof(warning), "No se pudo conectar al catálogo oficial de NeoForge (%s).",
               tmp_err[0] ? tmp_err : "sin respuesta");
    }
  }

  WinHttpCloseHandle(hSession);
  char esc_warn[512] = {0};
  sanitize_json_str(warning, esc_warn, sizeof(esc_warn));
  _snprintf(out_buf + pos, out_cap - pos,
            "],\"loader\":\"%s\",\"gameVersion\":\"%s\",\"stale\":%s,\"supported\":%s,\"source\":\"native-host\",\"warning\":%s%s%s}",
            esc_ld, esc_gv, ok ? "false" : "true", supported ? "true" : "false",
            esc_warn[0] ? "\"" : "null", esc_warn[0] ? esc_warn : "", esc_warn[0] ? "\"" : "");
  out_buf[out_cap - 1] = '\0';
  return ok;
}

int pan_mc_list_java_json(const char* mc_ver, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;
  int req_major = required_java_for_mc_c(mc_ver);
  PanJavaEntry entries[32];
  int cnt = collect_java_entries_w(entries, 32);

  int sel_idx = -1;
  for (int i = 0; i < cnt; i++) {
    if (java_matches_req(entries[i].major, req_major)) {
      if (sel_idx < 0 || entries[i].major == req_major) {
        sel_idx = i;
        if (entries[i].major == req_major && strcmp(entries[i].source, "managed") == 0) break;
      }
    }
  }

  size_t pos = (size_t)_snprintf(out_buf, out_cap,
                                 "{\"ok\":true,\"requiredMajor\":%d,\"installed\":%s,\"installations\":[",
                                 req_major, (sel_idx >= 0) ? "true" : "false");
  for (int i = 0; i < cnt && pos + 640 < out_cap; i++) {
    char p_u8[MAX_PATH * 3] = {0};
    char ep[MAX_PATH * 3] = {0}, esrc[64] = {0};
    wide_to_utf8(entries[i].path, p_u8, sizeof(p_u8));
    sanitize_json_str(p_u8, ep, sizeof(ep));
    sanitize_json_str(entries[i].source, esrc, sizeof(esrc));
    pos += (size_t)_snprintf(out_buf + pos, out_cap - pos,
                             "%s{\"major\":%d,\"path\":\"%s\",\"source\":\"%s\"}",
                             i > 0 ? "," : "", entries[i].major, ep, esrc);
  }
  if (sel_idx >= 0 && pos + 640 < out_cap) {
    char p_u8[MAX_PATH * 3] = {0};
    char ep[MAX_PATH * 3] = {0}, esrc[64] = {0};
    wide_to_utf8(entries[sel_idx].path, p_u8, sizeof(p_u8));
    sanitize_json_str(p_u8, ep, sizeof(ep));
    sanitize_json_str(entries[sel_idx].source, esrc, sizeof(esrc));
    _snprintf(out_buf + pos, out_cap - pos,
              "],\"selected\":{\"major\":%d,\"path\":\"%s\",\"source\":\"%s\"}}",
              entries[sel_idx].major, ep, esrc);
  } else {
    _snprintf(out_buf + pos, out_cap - pos, "],\"selected\":null}");
  }
  out_buf[out_cap - 1] = '\0';
  return 1;
}

int pan_mc_install_java(int req_major, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;
  int java_major = (req_major >= 25) ? req_major : (req_major >= 21 ? 21 : (req_major >= 17 ? 17 : 8));
  if (!g_mc.base_dir[0]) {
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"Motor no inicializado\"}");
    return 0;
  }
  HINTERNET hSession = create_winhttp_session();
  if (!hSession) {
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"No se pudo inicializar WinHTTP\"}");
    return 0;
  }
  wchar_t runtime_dir[MAX_PATH], javaw_path[MAX_PATH];
  _snwprintf(runtime_dir, MAX_PATH, L"%ls\\runtime", g_mc.base_dir);
  runtime_dir[MAX_PATH - 1] = L'\0';
  char src_used[32] = {0};
  char err_msg[512] = {0};
  int ok = install_managed_java_w(hSession, java_major, runtime_dir, javaw_path, MAX_PATH,
                                  src_used, sizeof(src_used), err_msg, sizeof(err_msg), 0);
  WinHttpCloseHandle(hSession);
  if (!ok) {
    char e_err[1024] = {0};
    sanitize_json_str(err_msg[0] ? err_msg : "No se pudo instalar Java", e_err, sizeof(e_err));
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"%s\"}", e_err);
    out_buf[out_cap - 1] = '\0';
    return 0;
  }
  int found_major = probe_java_major(javaw_path);
  if (found_major <= 0) found_major = java_major;
  char p_u8[MAX_PATH * 3] = {0}, ep[MAX_PATH * 3] = {0}, esrc[64] = {0};
  wide_to_utf8(javaw_path, p_u8, sizeof(p_u8));
  sanitize_json_str(p_u8, ep, sizeof(ep));
  sanitize_json_str(src_used[0] ? src_used : "managed", esrc, sizeof(esrc));
  _snprintf(out_buf, out_cap,
            "{\"ok\":true,\"installed\":true,\"requiredMajor\":%d,\"selected\":{\"major\":%d,\"path\":\"%s\",\"source\":\"%s\"}}",
            java_major, found_major, ep, esrc);
  out_buf[out_cap - 1] = '\0';
  return 1;
}

int pan_mc_apply_options_now(const char* req_json_str, size_t req_len, char* err_out, size_t err_cap) {
  if (err_out && err_cap > 0) err_out[0] = '\0';
  if (!g_mc.base_dir[0] || !req_json_str || req_len == 0) {
    if (err_out && err_cap > 0) snprintf(err_out, err_cap, "Solicitud vacía o motor no inicializado");
    return 0;
  }
  PanJsonValue* root = pan_json_parse(req_json_str, req_len);
  if (!root || root->type != PAN_JSON_OBJECT) {
    pan_json_free(root);
    if (err_out && err_cap > 0) snprintf(err_out, err_cap, "JSON inválido");
    return 0;
  }

  wchar_t shared_dir[MAX_PATH], inst_root[MAX_PATH], shared_cfg_dir[MAX_PATH];
  _snwprintf(shared_dir, MAX_PATH, L"%ls\\shared", g_mc.base_dir);
  _snwprintf(inst_root, MAX_PATH, L"%ls\\instances", g_mc.base_dir);
  _snwprintf(shared_cfg_dir, MAX_PATH, L"%ls\\config", shared_dir);
  ensure_dir_w(shared_dir);
  ensure_dir_w(shared_cfg_dir);

  const char* opt_txt = pan_json_str(pan_json_get(root, "optionsTxt"), NULL);
  const char* pc_json = pan_json_str(pan_json_get(root, "panClientJson"), NULL);

  if (opt_txt && opt_txt[0]) {
    wchar_t shared_opt[MAX_PATH], init_flag[MAX_PATH];
    _snwprintf(shared_opt, MAX_PATH, L"%ls\\options.txt", shared_dir);
    _snwprintf(init_flag, MAX_PATH, L"%ls\\pan-options-initialized.flag", shared_dir);
    merge_options_txt_w(shared_opt, opt_txt);
    write_entire_file_w(init_flag, "1", 1);

    wchar_t search[MAX_PATH];
    _snwprintf(search, MAX_PATH, L"%ls\\*", inst_root);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(search, &fd);
    if (h != INVALID_HANDLE_VALUE) {
      do {
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
            wcscmp(fd.cFileName, L".") != 0 && wcscmp(fd.cFileName, L"..") != 0) {
          wchar_t iopt[MAX_PATH];
          _snwprintf(iopt, MAX_PATH, L"%ls\\%ls\\options.txt", inst_root, fd.cFileName);
          if (file_exists_nonempty_w(iopt)) {
            merge_options_txt_w(iopt, opt_txt);
          }
        }
      } while (FindNextFileW(h, &fd));
      FindClose(h);
    }
  }

  if (pc_json && pc_json[0]) {
    wchar_t shared_pc[MAX_PATH];
    _snwprintf(shared_pc, MAX_PATH, L"%ls\\pan-client.json", shared_cfg_dir);
    write_entire_file_w(shared_pc, pc_json, strlen(pc_json));

    wchar_t search[MAX_PATH];
    _snwprintf(search, MAX_PATH, L"%ls\\*", inst_root);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(search, &fd);
    if (h != INVALID_HANDLE_VALUE) {
      do {
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
            wcscmp(fd.cFileName, L".") != 0 && wcscmp(fd.cFileName, L"..") != 0) {
          wchar_t icfg_dir[MAX_PATH], ipc[MAX_PATH];
          _snwprintf(icfg_dir, MAX_PATH, L"%ls\\%ls\\config", inst_root, fd.cFileName);
          ensure_dir_w(icfg_dir);
          _snwprintf(ipc, MAX_PATH, L"%ls\\pan-client.json", icfg_dir);
          write_entire_file_w(ipc, pc_json, strlen(pc_json));
        }
      } while (FindNextFileW(h, &fd));
      FindClose(h);
    }
  }

  pan_json_free(root);
  return 1;
}

/* =========================================================================
 * Minecraft for Windows (Bedrock Edition) Detection, Launch & Auto-Install
 * ========================================================================= */

typedef struct {
  int installed;
  char version[64];
  char package_family[128];
  int preview_installed;
  char preview_version[64];
  char com_mojang_dir[MAX_PATH * 3];
} PanBedrockPkgInfo;

typedef struct {
  volatile LONG active;
  char state[32];
  int progress;
  char step[512];
  char error[1024];
  int installed;
  int opened_store;
  char version[64];
} PanBedrockInstallState;

static PanBedrockInstallState g_bedrock_install = {0, "idle", 0, "", "", 0, 0, ""};

static int run_hidden_capture_w(
    const wchar_t* cmd_line_ro,
    char* out_buf,
    size_t out_cap,
    DWORD timeout_ms,
    DWORD* exit_code_out) {
  if (out_buf && out_cap > 0) out_buf[0] = '\0';
  if (exit_code_out) *exit_code_out = 1;
  if (!cmd_line_ro) return 0;

  wchar_t cmd[4096];
  wcsncpy(cmd, cmd_line_ro, 4095);
  cmd[4095] = L'\0';

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;
  HANDLE hRead = NULL, hWrite = NULL;
  int has_pipe = CreatePipe(&hRead, &hWrite, &sa, 0);
  if (has_pipe) SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  ZeroMemory(&pi, sizeof(pi));
  si.cb = sizeof(si);
  if (has_pipe) {
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = hWrite;
    si.hStdError = hWrite;
    si.hStdInput = INVALID_HANDLE_VALUE;
  }

  if (!CreateProcessW(NULL, cmd, NULL, NULL, has_pipe ? TRUE : FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
    if (hWrite) CloseHandle(hWrite);
    if (hRead) CloseHandle(hRead);
    return 0;
  }
  if (hWrite) {
    CloseHandle(hWrite);
    hWrite = NULL;
  }

  size_t len = 0;
  if (has_pipe && hRead) {
    if (out_buf && out_cap > 1) {
      DWORD rd = 0;
      while (len + 1 < out_cap &&
             ReadFile(hRead, out_buf + len, (DWORD)(out_cap - 1 - len), &rd, NULL) && rd > 0) {
        len += (size_t)rd;
      }
      out_buf[len] = '\0';
    } else {
      char sink[512];
      DWORD rd = 0;
      while (ReadFile(hRead, sink, sizeof(sink), &rd, NULL) && rd > 0) {}
    }
    CloseHandle(hRead);
    hRead = NULL;
  }

  DWORD wr = WaitForSingleObject(pi.hProcess, timeout_ms);
  DWORD ec = 1;
  if (wr == WAIT_OBJECT_0) {
    GetExitCodeProcess(pi.hProcess, &ec);
  } else {
    TerminateProcess(pi.hProcess, 1);
  }
  if (exit_code_out) *exit_code_out = ec;
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return 1;
}

static void url_encode_utf8(const char* src, char* dst, size_t cap) {
  static const char HEX[] = "0123456789ABCDEF";
  size_t j = 0;
  for (size_t i = 0; src && src[i] && j + 4 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      dst[j++] = (char)c;
    } else {
      dst[j++] = '%';
      dst[j++] = HEX[(c >> 4) & 0x0F];
      dst[j++] = HEX[c & 0x0F];
    }
  }
  dst[j] = '\0';
}

static void query_bedrock_pkg_info(PanBedrockPkgInfo* info) {
  ZeroMemory(info, sizeof(*info));
  strcpy(info->package_family, "Microsoft.MinecraftUWP_8wekyb3d8bbwe");

  wchar_t localApp[MAX_PATH] = L"";
  if (GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH) > 0) {
    wchar_t comMojang[MAX_PATH];
    _snwprintf(comMojang, MAX_PATH,
               L"%ls\\Packages\\Microsoft.MinecraftUWP_8wekyb3d8bbwe\\LocalState\\games\\com.mojang",
               localApp);
    comMojang[MAX_PATH - 1] = L'\0';
    wide_to_utf8(comMojang, info->com_mojang_dir, sizeof(info->com_mojang_dir));
  }

  static const wchar_t* PS_CHECK =
      L"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "
      L"\"$ErrorActionPreference='SilentlyContinue';"
      L"$p=Get-AppxPackage -Name 'Microsoft.MinecraftUWP'|Select-Object -First 1;"
      L"if(-not $p){$p=Get-AppxPackage|Where-Object{$_.Name -in @('Microsoft.MinecraftWindows','Microsoft.MinecraftBedrock')}|Select-Object -First 1};"
      L"$b=Get-AppxPackage -Name 'Microsoft.MinecraftWindowsBeta'|Select-Object -First 1;"
      L"@{installed=($null -ne $p);version=$(if($p){[string]$p.Version}else{''});"
      L"packageFamilyName=$(if($p -and $p.PackageFamilyName){[string]$p.PackageFamilyName}else{'Microsoft.MinecraftUWP_8wekyb3d8bbwe'});"
      L"previewInstalled=($null -ne $b);previewVersion=$(if($b){[string]$b.Version}else{''})}"
      L"|ConvertTo-Json -Compress\"";

  char jsonOut[2048] = {0};
  DWORD ec = 1;
  if (run_hidden_capture_w(PS_CHECK, jsonOut, sizeof(jsonOut), 12000, &ec) && jsonOut[0]) {
    const char* jstart = strchr(jsonOut, '{');
    if (jstart) {
      PanJsonValue* root = pan_json_parse(jstart, strlen(jstart));
      if (root && root->type == PAN_JSON_OBJECT) {
        info->installed = pan_json_bool(pan_json_get(root, "installed"), 0);
        const char* ver = pan_json_str(pan_json_get(root, "version"), "");
        const char* fam = pan_json_str(pan_json_get(root, "packageFamilyName"), "");
        info->preview_installed = pan_json_bool(pan_json_get(root, "previewInstalled"), 0);
        const char* pver = pan_json_str(pan_json_get(root, "previewVersion"), "");
        if (ver[0]) {
          strncpy(info->version, ver, sizeof(info->version) - 1);
          info->installed = 1;
        }
        if (fam[0]) {
          strncpy(info->package_family, fam, sizeof(info->package_family) - 1);
        }
        if (pver[0]) {
          strncpy(info->preview_version, pver, sizeof(info->preview_version) - 1);
          info->preview_installed = 1;
        }
      }
      pan_json_free(root);
    }
  }
}

int pan_mc_bedrock_status_json(char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;
  PanBedrockPkgInfo info;
  query_bedrock_pkg_info(&info);

  char ev[128] = "", epv[128] = "", efam[256] = "", ecm[MAX_PATH * 3] = "";
  sanitize_json_str(info.version, ev, sizeof(ev));
  sanitize_json_str(info.preview_version, epv, sizeof(epv));
  sanitize_json_str(info.package_family, efam, sizeof(efam));
  sanitize_json_str(info.com_mojang_dir, ecm, sizeof(ecm));

  _snprintf(
      out_buf, out_cap,
      "{\"ok\":true,\"supportedPlatform\":true,\"platform\":\"windows\","
      "\"installed\":%s,\"previewInstalled\":%s,"
      "\"canLaunchBedrock\":true,\"canAutoInstall\":true,"
      "\"editionName\":\"Minecraft for Windows\","
      "\"version\":\"%s\",\"previewVersion\":\"%s\","
      "\"packageFamilyName\":\"%s\","
      "\"mcpelauncherInstalled\":false,"
      "\"storeProductId\":\"9NBLGGH2JHXJ\","
      "\"storeUrl\":\"ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ\","
      "\"webStoreUrl\":\"https://apps.microsoft.com/detail/9NBLGGH2JHXJ\","
      "\"comMojangDir\":\"%s\"}",
      info.installed ? "true" : "false",
      info.preview_installed ? "true" : "false",
      ev, epv, efam, ecm);
  out_buf[out_cap - 1] = '\0';
  return 1;
}

int pan_mc_bedrock_launch(const char* req_json_str, size_t req_len, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;

  int want_preview = 0;
  char srv_name[64] = "";
  char srv_host[256] = "";
  int srv_port = 19132;

  if (req_json_str && req_len > 0) {
    PanJsonValue* root = pan_json_parse(req_json_str, req_len);
    if (root && root->type == PAN_JSON_OBJECT) {
      want_preview = pan_json_bool(pan_json_get(root, "preview"), 0);
      const PanJsonValue* srv = pan_json_get(root, "server");
      if (srv && srv->type == PAN_JSON_OBJECT) {
        const char* rn = pan_json_str(pan_json_get(srv, "name"), "");
        const char* rh = pan_json_str(pan_json_get(srv, "host"), "");
        int rp = (int)pan_json_num(pan_json_get(srv, "port"), 19132);
        if (rp < 1 || rp > 65535) rp = 19132;
        srv_port = rp;
        size_t ni = 0;
        for (size_t i = 0; rn[i] && ni + 1 < sizeof(srv_name); i++) {
          char ch = rn[i];
          if (ch == '|' || ch == '?' || ch == '&' || ch == '<' || ch == '>' || ch == '\\' || ch == '/') ch = ' ';
          srv_name[ni++] = ch;
        }
        srv_name[ni] = '\0';
        size_t hi = 0;
        for (size_t i = 0; rh[i] && hi + 1 < sizeof(srv_host); i++) {
          unsigned char ch = (unsigned char)rh[i];
          if (isalnum(ch) || ch == '.' || ch == '_' || ch == '-') {
            srv_host[hi++] = (char)ch;
          }
        }
        srv_host[hi] = '\0';
      }
    }
    pan_json_free(root);
  }

  PanBedrockPkgInfo info;
  query_bedrock_pkg_info(&info);
  int is_inst = want_preview ? info.preview_installed : info.installed;
  if (!is_inst) {
    _snprintf(
        out_buf, out_cap,
        "{\"ok\":false,\"installed\":false,\"code\":\"BEDROCK_NOT_INSTALLED\","
        "\"storeProductId\":\"9NBLGGH2JHXJ\","
        "\"error\":\"Minecraft for Windows no est\\u00e1 instalado en este equipo.\"}");
    out_buf[out_cap - 1] = '\0';
    return 0;
  }

  char uri_u8[768];
  if (srv_host[0]) {
    char enc_name[256] = "";
    url_encode_utf8(srv_name[0] ? srv_name : srv_host, enc_name, sizeof(enc_name));
    _snprintf(uri_u8, sizeof(uri_u8), "%s?addExternalServer=%s|%s:%d",
              want_preview ? "minecraft-preview://" : "minecraft://",
              enc_name, srv_host, srv_port);
  } else {
    _snprintf(uri_u8, sizeof(uri_u8), "%s",
              want_preview ? "minecraft-preview://" : "minecraft://");
  }
  uri_u8[sizeof(uri_u8) - 1] = '\0';

  wchar_t uri_w[768];
  utf8_to_wide(uri_u8, uri_w, 768);
  HINSTANCE hRes = ShellExecuteW(NULL, L"open", uri_w, NULL, NULL, SW_SHOWNORMAL);
  if ((INT_PTR)hRes <= 32 && !srv_host[0]) {
    wchar_t appsArgs[256];
    wchar_t famW[128];
    utf8_to_wide(want_preview ? "Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe" : info.package_family, famW, 128);
    _snwprintf(appsArgs, 256, L"shell:AppsFolder\\%ls!App", famW);
    appsArgs[255] = L'\0';
    hRes = ShellExecuteW(NULL, L"open", L"explorer.exe", appsArgs, NULL, SW_SHOWNORMAL);
  }

  if ((INT_PTR)hRes <= 32) {
    _snprintf(out_buf, out_cap,
              "{\"ok\":false,\"installed\":true,\"error\":\"No se pudo abrir el protocolo minecraft:// en Windows.\"}");
    out_buf[out_cap - 1] = '\0';
    return 0;
  }

  char e_uri[1024] = "", e_ver[128] = "";
  sanitize_json_str(uri_u8, e_uri, sizeof(e_uri));
  sanitize_json_str(want_preview ? info.preview_version : info.version, e_ver, sizeof(e_ver));
  _snprintf(out_buf, out_cap,
            "{\"ok\":true,\"installed\":true,\"launched\":true,\"version\":\"%s\",\"uri\":\"%s\"}",
            e_ver, e_uri);
  out_buf[out_cap - 1] = '\0';
  return 1;
}

static void set_bedrock_install_state(
    const char* st,
    int progress,
    const char* step,
    const char* err,
    int installed,
    int opened_store,
    const char* ver) {
  if (g_mc.initialized) EnterCriticalSection(&g_mc.cs);
  strncpy(g_bedrock_install.state, st ? st : "idle", sizeof(g_bedrock_install.state) - 1);
  g_bedrock_install.state[sizeof(g_bedrock_install.state) - 1] = '\0';
  g_bedrock_install.progress = progress;
  if (step) {
    strncpy(g_bedrock_install.step, step, sizeof(g_bedrock_install.step) - 1);
    g_bedrock_install.step[sizeof(g_bedrock_install.step) - 1] = '\0';
  }
  if (err) {
    strncpy(g_bedrock_install.error, err, sizeof(g_bedrock_install.error) - 1);
    g_bedrock_install.error[sizeof(g_bedrock_install.error) - 1] = '\0';
  }
  g_bedrock_install.installed = installed;
  g_bedrock_install.opened_store = opened_store;
  if (ver) {
    strncpy(g_bedrock_install.version, ver, sizeof(g_bedrock_install.version) - 1);
    g_bedrock_install.version[sizeof(g_bedrock_install.version) - 1] = '\0';
  }
  if (g_mc.initialized) LeaveCriticalSection(&g_mc.cs);
}

static DWORD WINAPI BedrockInstallThread(LPVOID param) {
  (void)param;
  PanBedrockPkgInfo pre;
  query_bedrock_pkg_info(&pre);
  if (pre.installed) {
    set_bedrock_install_state("done", 100, "Minecraft for Windows ya está instalado.", "", 1, 0, pre.version);
    InterlockedExchange(&g_bedrock_install.active, 0);
    return 0;
  }

  set_bedrock_install_state(
      "installing", 25,
      "Descargando e instalando la última versión oficial desde Microsoft Store (winget)...",
      "", 0, 0, "");

  char wgOut[8192] = {0};
  DWORD wgEc = 1;
  static const wchar_t* WINGET_CMD =
      L"winget.exe install --id 9NBLGGH2JHXJ --source msstore --accept-package-agreements --accept-source-agreements --silent";
  int spawned = run_hidden_capture_w(WINGET_CMD, wgOut, sizeof(wgOut), 300000, &wgEc);

  set_bedrock_install_state("verifying", 82, "Verificando paquete Microsoft.MinecraftUWP en Windows...", "", 0, 0, "");
  PanBedrockPkgInfo post;
  query_bedrock_pkg_info(&post);

  if (post.installed) {
    set_bedrock_install_state(
        "done", 100,
        "¡Minecraft for Windows instalado en su última versión oficial!",
        "", 1, 0, post.version);
  } else {
    ShellExecuteW(NULL, L"open", L"ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ", NULL, NULL, SW_SHOWNORMAL);
    const char* reason = !spawned
        ? "Winget no está disponible en este equipo. Se abrió Microsoft Store para instalar la última versión oficial de Minecraft for Windows."
        : "Microsoft Store requiere tu cuenta o confirmación de licencia para completar la descarga. Se abrió Microsoft Store directamente en Minecraft for Windows.";
    set_bedrock_install_state(
        "store_required", 100,
        reason,
        reason, 0, 1, "");
  }

  InterlockedExchange(&g_bedrock_install.active, 0);
  return 0;
}

int pan_mc_bedrock_install_start(char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;
  if (InterlockedCompareExchange(&g_bedrock_install.active, 1, 0) != 0) {
    _snprintf(out_buf, out_cap, "{\"ok\":true,\"started\":true,\"alreadyRunning\":true}");
    out_buf[out_cap - 1] = '\0';
    return 1;
  }
  set_bedrock_install_state(
      "installing", 10,
      "Preparando instalación oficial de Minecraft for Windows...",
      "", 0, 0, "");
  HANDLE hT = CreateThread(NULL, 0, BedrockInstallThread, NULL, 0, NULL);
  if (!hT) {
    InterlockedExchange(&g_bedrock_install.active, 0);
    set_bedrock_install_state("error", 100, "No se pudo iniciar el hilo de instalación.", "No se pudo crear el hilo.", 0, 0, "");
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"No se pudo iniciar la instalaci\\u00f3n.\"}");
    out_buf[out_cap - 1] = '\0';
    return 0;
  }
  CloseHandle(hT);
  _snprintf(out_buf, out_cap, "{\"ok\":true,\"started\":true}");
  out_buf[out_cap - 1] = '\0';
  return 1;
}

void pan_mc_bedrock_install_status_json(char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return;
  if (g_mc.initialized) EnterCriticalSection(&g_mc.cs);
  char e_st[64], e_step[1024], e_err[2048], e_ver[128];
  sanitize_json_str(g_bedrock_install.state, e_st, sizeof(e_st));
  sanitize_json_str(g_bedrock_install.step, e_step, sizeof(e_step));
  sanitize_json_str(g_bedrock_install.error, e_err, sizeof(e_err));
  sanitize_json_str(g_bedrock_install.version, e_ver, sizeof(e_ver));
  int prog = g_bedrock_install.progress;
  int inst = g_bedrock_install.installed;
  int opened = g_bedrock_install.opened_store;
  int active = (int)InterlockedCompareExchange(&g_bedrock_install.active, 0, 0);
  if (g_mc.initialized) LeaveCriticalSection(&g_mc.cs);

  _snprintf(
      out_buf, out_cap,
      "{\"ok\":true,\"installing\":%s,\"active\":%s,\"state\":\"%s\",\"progress\":%d,"
      "\"message\":\"%s\",\"step\":\"%s\",\"error\":%s%s%s,\"installed\":%s,\"openedStore\":%s,\"version\":\"%s\","
      "\"storeUrl\":\"ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ\","
      "\"webStoreUrl\":\"https://apps.microsoft.com/detail/9NBLGGH2JHXJ\"}",
      active ? "true" : "false",
      active ? "true" : "false",
      e_st[0] ? e_st : "idle",
      prog,
      e_step,
      e_step,
      e_err[0] ? "\"" : "null",
      e_err[0] ? e_err : "",
      e_err[0] ? "\"" : "",
      inst ? "true" : "false",
      opened ? "true" : "false",
      e_ver);
  out_buf[out_cap - 1] = '\0';
}

/* =========================================================================
 * Native Microsoft OAuth (Device Code -> Xbox Live -> XSTS -> Minecraft)
 * ========================================================================= */

typedef struct {
  int is_entra;
  char client_id[64];
  const char* dc_url;
  const char* tok_url;
  const char* scope;
  const char* rps_prefix;
} PanMsCfg;

static int is_entra_uuid_str(const char* s) {
  if (!s) return 0;
  size_t len = strlen(s);
  if (len != 36) return 0;
  for (size_t i = 0; i < 36; i++) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (s[i] != '-') return 0;
    } else {
      if (!isxdigit((unsigned char)s[i])) return 0;
    }
  }
  return 1;
}

static void resolve_ms_cfg(const char* cid_in, PanMsCfg* out) {
  memset(out, 0, sizeof(*out));
  if (cid_in && is_entra_uuid_str(cid_in)) {
    out->is_entra = 1;
    strncpy(out->client_id, cid_in, sizeof(out->client_id) - 1);
    out->dc_url = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
    out->tok_url = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
    out->scope = "XboxLive.signin offline_access";
    out->rps_prefix = "d=";
  } else {
    out->is_entra = 0;
    strncpy(out->client_id, "00000000441cc96b", sizeof(out->client_id) - 1);
    out->dc_url = "https://login.live.com/oauth20_connect.srf";
    out->tok_url = "https://login.live.com/oauth20_token.srf";
    out->scope = "service::user.auth.xboxlive.com::MBI_SSL";
    out->rps_prefix = "t=";
  }
}

static void url_encode_form(const char* src, char* dst, size_t cap) {
  static const char hex[] = "0123456789ABCDEF";
  size_t j = 0;
  for (size_t i = 0; src && src[i] && j + 4 < cap; i++) {
    unsigned char c = (unsigned char)src[i];
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
        c == '-' || c == '_' || c == '.' || c == '~') {
      dst[j++] = (char)c;
    } else {
      dst[j++] = '%';
      dst[j++] = hex[(c >> 4) & 0xF];
      dst[j++] = hex[c & 0xF];
    }
  }
  dst[j] = '\0';
}

static PanJsonValue* ms_winhttp_call(
    HINTERNET hSession,
    const wchar_t* method,
    const char* url_utf8,
    const char* body,
    const wchar_t* content_type,
    const char* bearer,
    DWORD* out_status) {
  if (out_status) *out_status = 0;
  wchar_t wurl[2048];
  if (!utf8_to_wide(url_utf8, wurl, 2048)) return NULL;

  wchar_t host[256] = {0};
  wchar_t path_buf[1792] = {0};
  wchar_t extra[512] = {0};
  URL_COMPONENTS uc;
  ZeroMemory(&uc, sizeof(uc));
  uc.dwStructSize = sizeof(uc);
  uc.lpszHostName = host;
  uc.dwHostNameLength = 256;
  uc.lpszUrlPath = path_buf;
  uc.dwUrlPathLength = 1500;
  uc.lpszExtraInfo = extra;
  uc.dwExtraInfoLength = 512;
  if (!WinHttpCrackUrl(wurl, 0, 0, &uc)) return NULL;

  wchar_t full_path[2048];
  _snwprintf(full_path, 2048, L"%ls%ls", path_buf[0] ? path_buf : L"/", extra);
  full_path[2047] = L'\0';

  HINTERNET hConn = WinHttpConnect(hSession, host, uc.nPort, 0);
  if (!hConn) return NULL;
  HINTERNET hReq = WinHttpOpenRequest(hConn, method, full_path, NULL,
                                      WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
  if (!hReq) {
    WinHttpCloseHandle(hConn);
    return NULL;
  }

  WinHttpAddRequestHeaders(hReq, L"Accept: application/json\r\n", (ULONG)-1L, WINHTTP_ADDREQ_FLAG_ADD);
  if (content_type && content_type[0]) {
    wchar_t ct_hdr[256];
    _snwprintf(ct_hdr, 256, L"Content-Type: %ls\r\n", content_type);
    WinHttpAddRequestHeaders(hReq, ct_hdr, (ULONG)-1L, WINHTTP_ADDREQ_FLAG_ADD);
  }
  if (bearer && bearer[0]) {
    wchar_t w_auth[4096];
    wchar_t w_tok[3800];
    if (utf8_to_wide(bearer, w_tok, 3800)) {
      _snwprintf(w_auth, 4096, L"Authorization: Bearer %ls\r\n", w_tok);
      WinHttpAddRequestHeaders(hReq, w_auth, (ULONG)-1L, WINHTTP_ADDREQ_FLAG_ADD);
    }
  }

  DWORD body_len = (body && body[0]) ? (DWORD)strlen(body) : 0;
  BOOL sent = WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                                 body_len ? (LPVOID)body : WINHTTP_NO_REQUEST_DATA,
                                 body_len, body_len, 0);
  if (!sent || !WinHttpReceiveResponse(hReq, NULL)) {
    WinHttpCloseHandle(hReq);
    WinHttpCloseHandle(hConn);
    return NULL;
  }

  DWORD sc = 0, sc_sz = sizeof(sc);
  WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                      WINHTTP_HEADER_NAME_BY_INDEX, &sc, &sc_sz, WINHTTP_NO_HEADER_INDEX);
  if (out_status) *out_status = sc;

  size_t cap = 4096, len = 0;
  char* mem = (char*)malloc(cap);
  if (!mem) {
    WinHttpCloseHandle(hReq);
    WinHttpCloseHandle(hConn);
    return NULL;
  }
  uint8_t chunk[8192];
  int truncated = 0;
  for (;;) {
    DWORD avail = 0;
    if (!WinHttpQueryDataAvailable(hReq, &avail) || avail == 0) break;
    while (avail > 0) {
      DWORD to_read = avail > sizeof(chunk) ? (DWORD)sizeof(chunk) : avail;
      DWORD rd = 0;
      if (!WinHttpReadData(hReq, chunk, to_read, &rd) || rd == 0) break;
      avail -= rd;
      if (len + rd + 1 > cap) {
        size_t ncap = cap * 2;
        while (ncap < len + rd + 1) ncap *= 2;
        if (ncap > 2u * 1024u * 1024u) {
          truncated = 1;
          break;
        }
        char* nb = (char*)realloc(mem, ncap);
        if (!nb) {
          truncated = 1;
          break;
        }
        mem = nb;
        cap = ncap;
      }
      memcpy(mem + len, chunk, rd);
      len += rd;
    }
    if (truncated) break;
  }
  mem[len] = '\0';
  WinHttpCloseHandle(hReq);
  WinHttpCloseHandle(hConn);

  PanJsonValue* v = pan_json_parse(mem, len);
  free(mem);
  return v;
}

static int ms_exchange_for_minecraft(
    HINTERNET hSession,
    const char* msa_token,
    const char* refresh_token,
    const PanMsCfg* cfg,
    char* out_account_json,
    size_t out_cap,
    char* err_out,
    size_t err_cap) {
  char* esc_msa = (char*)malloc(4096);
  char* xbl_body = (char*)malloc(4608);
  if (!esc_msa || !xbl_body) {
    free(esc_msa);
    free(xbl_body);
    _snprintf(err_out, err_cap, "Sin memoria");
    return 0;
  }
  sanitize_json_str(msa_token, esc_msa, 4096);
  _snprintf(xbl_body, 4608,
            "{\"Properties\":{\"AuthMethod\":\"RPS\",\"SiteName\":\"user.auth.xboxlive.com\",\"RpsTicket\":\"%s%s\"},"
            "\"RelyingParty\":\"http://auth.xboxlive.com\",\"TokenType\":\"JWT\"}",
            cfg->rps_prefix, esc_msa);
  free(esc_msa);

  DWORD sc = 0;
  PanJsonValue* xbl = ms_winhttp_call(hSession, L"POST", "https://user.auth.xboxlive.com/user/authenticate",
                                      xbl_body, L"application/json", NULL, &sc);
  free(xbl_body);
  const char* xbl_tok = xbl ? pan_json_str(pan_json_get(xbl, "Token"), "") : "";
  const PanJsonValue* xui_arr = xbl ? pan_json_get(pan_json_get(xbl, "DisplayClaims"), "xui") : NULL;
  const PanJsonValue* xui0 = (xui_arr && xui_arr->type == PAN_JSON_ARRAY && xui_arr->u.arr.count > 0) ? xui_arr->u.arr.items[0] : NULL;
  const char* uhs = xui0 ? pan_json_str(pan_json_get(xui0, "uhs"), "") : "";
  if (sc < 200 || sc >= 300 || !xbl_tok[0] || !uhs[0]) {
    if (xbl) pan_json_free(xbl);
    _snprintf(err_out, err_cap, "Xbox Live rechazó el token Microsoft (HTTP %lu).", (unsigned long)sc);
    return 0;
  }

  char* esc_xbl = (char*)malloc(4096);
  char* xsts_body = (char*)malloc(4608);
  if (!esc_xbl || !xsts_body) {
    free(esc_xbl);
    free(xsts_body);
    pan_json_free(xbl);
    _snprintf(err_out, err_cap, "Sin memoria");
    return 0;
  }
  sanitize_json_str(xbl_tok, esc_xbl, 4096);
  _snprintf(xsts_body, 4608,
            "{\"Properties\":{\"SandboxId\":\"RETAIL\",\"UserTokens\":[\"%s\"]},"
            "\"RelyingParty\":\"rp://api.minecraftservices.com/\",\"TokenType\":\"JWT\"}",
            esc_xbl);
  free(esc_xbl);

  char uhs_copy[128] = {0};
  strncpy(uhs_copy, uhs, sizeof(uhs_copy) - 1);
  pan_json_free(xbl);

  PanJsonValue* xsts = ms_winhttp_call(hSession, L"POST", "https://xsts.auth.xboxlive.com/xsts/authorize",
                                       xsts_body, L"application/json", NULL, &sc);
  free(xsts_body);
  const char* xsts_tok = xsts ? pan_json_str(pan_json_get(xsts, "Token"), "") : "";
  if (sc < 200 || sc >= 300 || !xsts_tok[0]) {
    long long xerr = xsts ? (long long)pan_json_num(pan_json_get(xsts, "XErr"), 0) : 0;
    if (xsts) pan_json_free(xsts);
    if (xerr == 2148916233LL) {
      _snprintf(err_out, err_cap, "Tu cuenta Microsoft aún no tiene perfil Xbox Live. Inicia sesión una vez en xbox.com.");
    } else if (xerr == 2148916238LL) {
      _snprintf(err_out, err_cap, "La cuenta es menor de edad y requiere un grupo familiar en account.microsoft.com/family.");
    } else if (xerr == 2148916236LL || xerr == 2148916237LL) {
      _snprintf(err_out, err_cap, "La cuenta requiere verificación de edad adulta en Xbox.");
    } else {
      _snprintf(err_out, err_cap, "Error de autorización Xbox Live (XSTS %lld).", xerr);
    }
    return 0;
  }

  const PanJsonValue* sxui_arr = pan_json_get(pan_json_get(xsts, "DisplayClaims"), "xui");
  const PanJsonValue* sxui0 = (sxui_arr && sxui_arr->type == PAN_JSON_ARRAY && sxui_arr->u.arr.count > 0) ? sxui_arr->u.arr.items[0] : NULL;
  const char* sx_uhs = sxui0 ? pan_json_str(pan_json_get(sxui0, "uhs"), uhs_copy) : uhs_copy;
  const char* sx_xid = sxui0 ? pan_json_str(pan_json_get(sxui0, "xid"), sx_uhs) : sx_uhs;

  char xuid_copy[128] = {0};
  strncpy(xuid_copy, (sx_xid && sx_xid[0]) ? sx_xid : uhs_copy, sizeof(xuid_copy) - 1);

  char* esc_id = (char*)malloc(4608);
  char* mc_body = (char*)malloc(5120);
  if (!esc_id || !mc_body) {
    free(esc_id);
    free(mc_body);
    pan_json_free(xsts);
    _snprintf(err_out, err_cap, "Sin memoria");
    return 0;
  }
  char raw_id[4300];
  _snprintf(raw_id, sizeof(raw_id), "XBL3.0 x=%s;%s", (sx_uhs && sx_uhs[0]) ? sx_uhs : uhs_copy, xsts_tok);
  sanitize_json_str(raw_id, esc_id, 4608);
  _snprintf(mc_body, 5120, "{\"identityToken\":\"%s\"}", esc_id);
  free(esc_id);
  pan_json_free(xsts);

  PanJsonValue* mc = ms_winhttp_call(hSession, L"POST", "https://api.minecraftservices.com/authentication/login_with_xbox",
                                     mc_body, L"application/json", NULL, &sc);
  free(mc_body);
  const char* mc_tok = mc ? pan_json_str(pan_json_get(mc, "access_token"), "") : "";
  double exp_sec = mc ? pan_json_num(pan_json_get(mc, "expires_in"), 86400.0) : 86400.0;
  if (sc < 200 || sc >= 300 || !mc_tok[0]) {
    if (mc) pan_json_free(mc);
    _snprintf(err_out, err_cap, "Minecraft Services rechazó el inicio de sesión (HTTP %lu).", (unsigned long)sc);
    return 0;
  }
  char* mc_tok_copy = xstrdup(mc_tok);
  pan_json_free(mc);

  PanJsonValue* prof = ms_winhttp_call(hSession, L"GET", "https://api.minecraftservices.com/minecraft/profile",
                                       NULL, NULL, mc_tok_copy, &sc);
  const char* p_id = prof ? pan_json_str(pan_json_get(prof, "id"), "") : "";
  const char* p_name = prof ? pan_json_str(pan_json_get(prof, "name"), "") : "";
  if (sc < 200 || sc >= 300 || !p_id[0] || !p_name[0]) {
    if (prof) pan_json_free(prof);
    free(mc_tok_copy);
    _snprintf(err_out, err_cap, "Esta cuenta Microsoft no tiene Minecraft Java Edition o aún no creó su perfil en minecraft.net.");
    return 0;
  }

  char raw_u[40] = {0};
  size_t ri = 0;
  for (size_t i = 0; p_id[i] && ri < 32; i++) {
    if (isxdigit((unsigned char)p_id[i])) raw_u[ri++] = (char)tolower((unsigned char)p_id[i]);
  }
  raw_u[ri] = '\0';
  char dashed[48] = {0};
  if (ri == 32) {
    _snprintf(dashed, sizeof(dashed), "%.8s-%.4s-%.4s-%.4s-%.12s",
              raw_u, raw_u + 8, raw_u + 12, raw_u + 16, raw_u + 20);
  } else {
    strncpy(dashed, raw_u, sizeof(dashed) - 1);
  }

  FILETIME ft;
  ULARGE_INTEGER uli;
  GetSystemTimeAsFileTime(&ft);
  uli.LowPart = ft.dwLowDateTime;
  uli.HighPart = ft.dwHighDateTime;
  long long now_ms = (long long)((uli.QuadPart - 116444736000000000ULL) / 10000ULL);
  long long exp_ms = now_ms + (long long)(exp_sec > 300.0 ? exp_sec : 86400.0) * 1000LL;

  char e_name[128], e_xuid[256];
  char* e_mc = (char*)malloc(4096);
  char* e_rt = (char*)malloc(4096);
  sanitize_json_str(p_name, e_name, sizeof(e_name));
  sanitize_json_str(xuid_copy, e_xuid, sizeof(e_xuid));
  if (e_mc) sanitize_json_str(mc_tok_copy, e_mc, 4096);
  if (e_rt) sanitize_json_str(refresh_token ? refresh_token : "", e_rt, 4096);

  _snprintf(out_account_json, out_cap,
            "{\"id\":\"%s\",\"uuid\":\"%s\",\"rawUuid\":\"%s\",\"name\":\"%s\",\"xuid\":\"%s\","
            "\"accessToken\":\"%s\",\"refreshToken\":\"%s\",\"expiresAt\":%lld,"
            "\"clientId\":\"%s\",\"mode\":\"%s\",\"ownsMinecraft\":true}",
            dashed, dashed, raw_u, e_name, e_xuid,
            e_mc ? e_mc : "", e_rt ? e_rt : "", exp_ms,
            cfg->client_id, cfg->is_entra ? "entra" : "live");
  out_account_json[out_cap - 1] = '\0';

  free(e_mc);
  free(e_rt);
  free(mc_tok_copy);
  pan_json_free(prof);
  return 1;
}

int pan_mc_ms_device_code(const char* req_json, size_t req_len, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 256) return 0;
  PanJsonValue* jreq = (req_json && req_len > 0) ? pan_json_parse(req_json, req_len) : NULL;
  const char* cid = jreq ? pan_json_str(pan_json_get(jreq, "clientId"), "") : "";
  PanMsCfg cfg;
  resolve_ms_cfg(cid, &cfg);
  if (jreq) pan_json_free(jreq);

  HINTERNET hSess = create_winhttp_session();
  if (!hSess) {
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"No se pudo inicializar WinHTTP.\"}");
    return 0;
  }

  char e_cid[256], e_scope[512], form[1024];
  url_encode_form(cfg.client_id, e_cid, sizeof(e_cid));
  url_encode_form(cfg.scope, e_scope, sizeof(e_scope));
  if (cfg.is_entra) {
    _snprintf(form, sizeof(form), "client_id=%s&scope=%s", e_cid, e_scope);
  } else {
    _snprintf(form, sizeof(form), "client_id=%s&scope=%s&response_type=device_code", e_cid, e_scope);
  }

  DWORD sc = 0;
  PanJsonValue* resp = ms_winhttp_call(hSess, L"POST", cfg.dc_url, form,
                                       L"application/x-www-form-urlencoded", NULL, &sc);
  WinHttpCloseHandle(hSess);

  const char* dc = resp ? pan_json_str(pan_json_get(resp, "device_code"), "") : "";
  const char* uc = resp ? pan_json_str(pan_json_get(resp, "user_code"), "") : "";
  if (sc < 200 || sc >= 300 || !dc[0] || !uc[0]) {
    const char* ed = resp ? pan_json_str(pan_json_get(resp, "error_description"), "") : "";
    const char* er = resp ? pan_json_str(pan_json_get(resp, "error"), "") : "";
    char esc_err[1024];
    sanitize_json_str(ed[0] ? ed : (er[0] ? er : "No se pudo solicitar código Microsoft"), esc_err, sizeof(esc_err));
    if (resp) pan_json_free(resp);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"%s\"}", esc_err);
    out_buf[out_cap - 1] = '\0';
    return 0;
  }

  const char* vuri = pan_json_str(pan_json_get(resp, "verification_uri"), "https://www.microsoft.com/link");
  int interval = (int)pan_json_num(pan_json_get(resp, "interval"), 5.0);
  int expires_in = (int)pan_json_num(pan_json_get(resp, "expires_in"), 900.0);
  char s_dc[2048], s_uc[128], s_vuri[512];
  sanitize_json_str(dc, s_dc, sizeof(s_dc));
  sanitize_json_str(uc, s_uc, sizeof(s_uc));
  sanitize_json_str(vuri[0] ? vuri : "https://www.microsoft.com/link", s_vuri, sizeof(s_vuri));
  pan_json_free(resp);

  _snprintf(out_buf, out_cap,
            "{\"ok\":true,\"mode\":\"%s\",\"clientId\":\"%s\",\"deviceCode\":\"%s\","
            "\"userCode\":\"%s\",\"verificationUri\":\"%s\",\"interval\":%d,\"expiresIn\":%d,\"message\":\"\"}",
            cfg.is_entra ? "entra" : "live", cfg.client_id, s_dc, s_uc, s_vuri,
            interval < 2 ? 2 : interval, expires_in < 60 ? 60 : expires_in);
  out_buf[out_cap - 1] = '\0';
  return 1;
}

int pan_mc_ms_poll(const char* req_json, size_t req_len, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 512) return 400;
  PanJsonValue* jreq = (req_json && req_len > 0) ? pan_json_parse(req_json, req_len) : NULL;
  const char* cid = jreq ? pan_json_str(pan_json_get(jreq, "clientId"), "") : "";
  const char* dc = jreq ? pan_json_str(pan_json_get(jreq, "deviceCode"), "") : "";
  if (!dc[0]) {
    if (jreq) pan_json_free(jreq);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"error\",\"error\":\"Falta deviceCode.\"}");
    return 400;
  }
  PanMsCfg cfg;
  resolve_ms_cfg(cid, &cfg);

  char* e_dc = (char*)malloc(4096);
  char* form = (char*)malloc(4608);
  if (!e_dc || !form) {
    free(e_dc);
    free(form);
    if (jreq) pan_json_free(jreq);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"error\",\"error\":\"Sin memoria\"}");
    return 500;
  }
  url_encode_form(dc, e_dc, 4096);
  _snprintf(form, 4608, "grant_type=urn%%3Aietf%%3Aparams%%3Aoauth%%3Agrant-type%%3Adevice_code&client_id=%s&device_code=%s",
            cfg.client_id, e_dc);
  free(e_dc);
  if (jreq) pan_json_free(jreq);

  HINTERNET hSess = create_winhttp_session();
  if (!hSess) {
    free(form);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"error\",\"error\":\"Sin WinHTTP\"}");
    return 500;
  }

  DWORD sc = 0;
  PanJsonValue* resp = ms_winhttp_call(hSess, L"POST", cfg.tok_url, form,
                                       L"application/x-www-form-urlencoded", NULL, &sc);
  free(form);

  const char* err_c = resp ? pan_json_str(pan_json_get(resp, "error"), "") : "";
  if (strcmp(err_c, "authorization_pending") == 0) {
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    _snprintf(out_buf, out_cap, "{\"ok\":true,\"status\":\"pending\"}");
    return 200;
  }
  if (strcmp(err_c, "slow_down") == 0) {
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    _snprintf(out_buf, out_cap, "{\"ok\":true,\"status\":\"slow_down\"}");
    return 200;
  }
  if (strcmp(err_c, "expired_token") == 0) {
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"expired\",\"code\":\"EXPIRED\",\"error\":\"El código de Microsoft expiró. Vuelve a intentarlo.\"}");
    return 200;
  }
  if (strcmp(err_c, "authorization_declined") == 0 || strcmp(err_c, "access_denied") == 0) {
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"declined\",\"code\":\"DECLINED\",\"error\":\"Inicio de sesión cancelado en Microsoft.\"}");
    return 200;
  }

  const char* at = resp ? pan_json_str(pan_json_get(resp, "access_token"), "") : "";
  const char* rt = resp ? pan_json_str(pan_json_get(resp, "refresh_token"), "") : "";
  if (sc < 200 || sc >= 300 || !at[0]) {
    const char* ed = resp ? pan_json_str(pan_json_get(resp, "error_description"), "") : "";
    char esc_err[1024];
    sanitize_json_str(ed[0] ? ed : (err_c[0] ? err_c : "Error verificando código Microsoft"), esc_err, sizeof(esc_err));
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"error\",\"error\":\"%s\"}", esc_err);
    out_buf[out_cap - 1] = '\0';
    return 400;
  }

  char* acc_json = (char*)malloc(12288);
  char ex_err[512] = {0};
  int ex_ok = acc_json ? ms_exchange_for_minecraft(hSess, at, rt, &cfg, acc_json, 12288, ex_err, sizeof(ex_err)) : 0;
  if (resp) pan_json_free(resp);
  WinHttpCloseHandle(hSess);

  if (!ex_ok) {
    free(acc_json);
    char esc_err[1024];
    sanitize_json_str(ex_err, esc_err, sizeof(esc_err));
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"status\":\"error\",\"error\":\"%s\"}", esc_err);
    out_buf[out_cap - 1] = '\0';
    return 400;
  }

  _snprintf(out_buf, out_cap, "{\"ok\":true,\"status\":\"authenticated\",\"account\":%s}", acc_json);
  out_buf[out_cap - 1] = '\0';
  free(acc_json);
  return 200;
}

int pan_mc_ms_refresh(const char* req_json, size_t req_len, char* out_buf, size_t out_cap) {
  if (!out_buf || out_cap < 512) return 0;
  PanJsonValue* jreq = (req_json && req_len > 0) ? pan_json_parse(req_json, req_len) : NULL;
  const char* cid = jreq ? pan_json_str(pan_json_get(jreq, "clientId"), "") : "";
  const char* rt = jreq ? pan_json_str(pan_json_get(jreq, "refreshToken"), "") : "";
  if (!rt[0]) {
    if (jreq) pan_json_free(jreq);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"Falta refreshToken.\"}");
    return 0;
  }
  PanMsCfg cfg;
  resolve_ms_cfg(cid, &cfg);

  char e_scope[512];
  char* e_rt = (char*)malloc(4096);
  char* form = (char*)malloc(4608);
  char* rt_keep = xstrdup(rt);
  if (jreq) pan_json_free(jreq);
  if (!e_rt || !form || !rt_keep) {
    free(e_rt);
    free(form);
    free(rt_keep);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"Sin memoria\"}");
    return 0;
  }
  url_encode_form(cfg.scope, e_scope, sizeof(e_scope));
  url_encode_form(rt_keep, e_rt, 4096);
  _snprintf(form, 4608, "grant_type=refresh_token&client_id=%s&refresh_token=%s&scope=%s",
            cfg.client_id, e_rt, e_scope);
  free(e_rt);

  HINTERNET hSess = create_winhttp_session();
  if (!hSess) {
    free(form);
    free(rt_keep);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"Sin WinHTTP\"}");
    return 0;
  }

  DWORD sc = 0;
  PanJsonValue* resp = ms_winhttp_call(hSess, L"POST", cfg.tok_url, form,
                                       L"application/x-www-form-urlencoded", NULL, &sc);
  free(form);
  const char* at = resp ? pan_json_str(pan_json_get(resp, "access_token"), "") : "";
  const char* new_rt = resp ? pan_json_str(pan_json_get(resp, "refresh_token"), "") : "";
  if (sc < 200 || sc >= 300 || !at[0]) {
    const char* ed = resp ? pan_json_str(pan_json_get(resp, "error_description"), "") : "";
    char esc_err[1024];
    sanitize_json_str(ed[0] ? ed : "Sesión Microsoft caducada.", esc_err, sizeof(esc_err));
    if (resp) pan_json_free(resp);
    WinHttpCloseHandle(hSess);
    free(rt_keep);
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"%s\"}", esc_err);
    out_buf[out_cap - 1] = '\0';
    return 0;
  }

  char* acc_json = (char*)malloc(12288);
  char ex_err[512] = {0};
  int ex_ok = acc_json ? ms_exchange_for_minecraft(hSess, at, new_rt[0] ? new_rt : rt_keep, &cfg, acc_json, 12288, ex_err, sizeof(ex_err)) : 0;
  if (resp) pan_json_free(resp);
  WinHttpCloseHandle(hSess);
  free(rt_keep);

  if (!ex_ok) {
    free(acc_json);
    char esc_err[1024];
    sanitize_json_str(ex_err, esc_err, sizeof(esc_err));
    _snprintf(out_buf, out_cap, "{\"ok\":false,\"error\":\"%s\"}", esc_err);
    out_buf[out_cap - 1] = '\0';
    return 0;
  }

  _snprintf(out_buf, out_cap, "{\"ok\":true,\"account\":%s}", acc_json);
  out_buf[out_cap - 1] = '\0';
  free(acc_json);
  return 1;
}


