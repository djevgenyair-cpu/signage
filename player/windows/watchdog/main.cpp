// Сторож Signage Player для Windows.
//
// Запускается при входе пользователя (ярлык в автозагрузке) и держит плеер
// запущенным: если signage_player.exe закрыли, он упал или перестал подавать
// «пульс» (завис), сторож запускает его снова.
//
// Сторожа можно закрыть — тогда перезапуски прекращаются:
//   * значок в трее → «Остановить сторожа» (плеер продолжит работать)
//                   → «Закрыть плеер и сторожа»
//   * signage_watchdog.exe --stop          — закрыть плеер и сторожа
//   * signage_watchdog.exe --stop-watchdog — только сторожа
//
// Пульс плеера: %LOCALAPPDATA%\SignagePlayer\player.heartbeat (обновляется раз в 5 с).
// Журнал: %LOCALAPPDATA%\SignagePlayer\watchdog.log.

#include <windows.h>
#include <shellapi.h>
#include <tlhelp32.h>

#include <cstdarg>
#include <cstdio>
#include <cwchar>
#include <string>

namespace {

constexpr wchar_t kMutexName[] = L"Local\\SignagePlayerWatchdog";
constexpr wchar_t kStopAllEvent[] = L"Local\\SignagePlayerWatchdogStopAll";
constexpr wchar_t kStopSelfEvent[] = L"Local\\SignagePlayerWatchdogStopSelf";
constexpr wchar_t kPlayerExe[] = L"signage_player.exe";
constexpr wchar_t kWindowClass[] = L"SignagePlayerWatchdogWindow";

constexpr DWORD kTickMs = 2000;                    // как часто проверять
constexpr ULONGLONG kStartupGraceMs = 90 * 1000;   // время на запуск плеера до проверки пульса
constexpr ULONGLONG kHangTimeoutMs = 60 * 1000;    // нет пульса столько — считаем зависшим
constexpr int kFastRestartLimit = 5;               // столько перезапусков за минуту —
constexpr ULONGLONG kBackoffMs = 30 * 1000;        // — делаем паузу

constexpr UINT WM_TRAY = WM_APP + 1;
constexpr UINT kCmdRestart = 1;
constexpr UINT kCmdStopSelf = 2;
constexpr UINT kCmdStopAll = 3;
constexpr UINT kCmdOpenLog = 4;

std::wstring g_dataDir;
std::wstring g_appDir;
HWND g_window = nullptr;
HICON g_icon = nullptr;
UINT g_taskbarCreated = 0;
HANDLE g_player = nullptr;
bool g_restartRequested = false;

std::wstring DataDir() {
  wchar_t buf[MAX_PATH];
  DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, MAX_PATH);
  std::wstring dir = (n > 0 && n < MAX_PATH) ? std::wstring(buf) : std::wstring(L".");
  dir += L"\\SignagePlayer";
  CreateDirectoryW(dir.c_str(), nullptr);
  return dir;
}

std::wstring AppDir() {
  wchar_t buf[MAX_PATH];
  DWORD n = GetModuleFileNameW(nullptr, buf, MAX_PATH);
  std::wstring path(buf, n);
  return path.substr(0, path.find_last_of(L"\\/"));
}

std::wstring LogPath() { return g_dataDir + L"\\watchdog.log"; }

void Log(const wchar_t* fmt, ...) {
  std::wstring path = LogPath();
  // Простая ротация: больше 1 МБ — старый журнал в .old.
  WIN32_FILE_ATTRIBUTE_DATA attr;
  if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &attr) &&
      attr.nFileSizeLow > 1024 * 1024) {
    MoveFileExW(path.c_str(), (path + L".old").c_str(), MOVEFILE_REPLACE_EXISTING);
  }
  FILE* f = nullptr;
  if (_wfopen_s(&f, path.c_str(), L"a, ccs=UTF-8") != 0 || !f) return;
  SYSTEMTIME t;
  GetLocalTime(&t);
  fwprintf(f, L"%04d-%02d-%02d %02d:%02d:%02d  ", t.wYear, t.wMonth, t.wDay, t.wHour,
           t.wMinute, t.wSecond);
  va_list args;
  va_start(args, fmt);
  vfwprintf(f, fmt, args);
  va_end(args);
  fputwc(L'\n', f);
  fclose(f);
}

// Сколько миллисекунд назад менялся файл; MAXULONGLONG — если его нет.
ULONGLONG FileAgeMs(const std::wstring& path) {
  WIN32_FILE_ATTRIBUTE_DATA attr;
  if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &attr)) return MAXULONGLONG;
  FILETIME now;
  GetSystemTimeAsFileTime(&now);
  ULARGE_INTEGER a, b;
  a.LowPart = now.dwLowDateTime;
  a.HighPart = now.dwHighDateTime;
  b.LowPart = attr.ftLastWriteTime.dwLowDateTime;
  b.HighPart = attr.ftLastWriteTime.dwHighDateTime;
  if (a.QuadPart <= b.QuadPart) return 0;
  return (a.QuadPart - b.QuadPart) / 10000;
}

// Ищет уже работающий плеер в текущем сеансе (например, запущенный вручную).
HANDLE FindRunningPlayer() {
  DWORD session = 0;
  ProcessIdToSessionId(GetCurrentProcessId(), &session);
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return nullptr;
  PROCESSENTRY32W e{};
  e.dwSize = sizeof(e);
  HANDLE found = nullptr;
  for (BOOL ok = Process32FirstW(snap, &e); ok; ok = Process32NextW(snap, &e)) {
    if (_wcsicmp(e.szExeFile, kPlayerExe) != 0) continue;
    DWORD s = 0;
    if (!ProcessIdToSessionId(e.th32ProcessID, &s) || s != session) continue;
    found = OpenProcess(SYNCHRONIZE | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                        FALSE, e.th32ProcessID);
    if (found) break;
  }
  CloseHandle(snap);
  return found;
}

HANDLE LaunchPlayer() {
  std::wstring exe = g_appDir + L"\\" + kPlayerExe;
  std::wstring cmd = L"\"" + exe + L"\"";
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  PROCESS_INFORMATION pi{};
  // Режим ошибок наследуется: при падении плеера Windows не покажет окно
  // «Программа прекратила работу», которое держало бы процесс.
  if (!CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE, 0, nullptr,
                      g_appDir.c_str(), &si, &pi)) {
    Log(L"не удалось запустить %ls: ошибка %lu", exe.c_str(), GetLastError());
    return nullptr;
  }
  CloseHandle(pi.hThread);
  Log(L"плеер запущен, pid %lu", pi.dwProcessId);
  return pi.hProcess;
}

void KillPlayer(const wchar_t* reason) {
  if (!g_player) return;
  Log(L"плеер закрывается: %ls", reason);
  TerminateProcess(g_player, 1);
  WaitForSingleObject(g_player, 5000);
  CloseHandle(g_player);
  g_player = nullptr;
}

// ---- значок в трее ----

void AddTrayIcon() {
  NOTIFYICONDATAW nid{};
  nid.cbSize = sizeof(nid);
  nid.hWnd = g_window;
  nid.uID = 1;
  nid.uFlags = NIF_ICON | NIF_TIP | NIF_MESSAGE;
  nid.uCallbackMessage = WM_TRAY;
  nid.hIcon = g_icon;
  wcscpy_s(nid.szTip, L"Signage Player — сторож включён");
  Shell_NotifyIconW(NIM_ADD, &nid);
}

void RemoveTrayIcon() {
  NOTIFYICONDATAW nid{};
  nid.cbSize = sizeof(nid);
  nid.hWnd = g_window;
  nid.uID = 1;
  Shell_NotifyIconW(NIM_DELETE, &nid);
}

void ShowTrayMenu() {
  HMENU menu = CreatePopupMenu();
  AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"Сторож Signage Player работает");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, kCmdRestart, L"Перезапустить плеер");
  AppendMenuW(menu, MF_STRING, kCmdOpenLog, L"Открыть журнал");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, kCmdStopSelf, L"Остановить сторожа (плеер продолжит работу)");
  AppendMenuW(menu, MF_STRING, kCmdStopAll, L"Закрыть плеер и сторожа");
  POINT pt;
  GetCursorPos(&pt);
  SetForegroundWindow(g_window);  // иначе меню не закрывается по щелчку мимо
  TrackPopupMenu(menu, TPM_RIGHTBUTTON, pt.x, pt.y, 0, g_window, nullptr);
  PostMessageW(g_window, WM_NULL, 0, 0);
  DestroyMenu(menu);
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == g_taskbarCreated && g_taskbarCreated != 0) {  // Проводник перезапустился
    AddTrayIcon();
    return 0;
  }
  switch (msg) {
    case WM_TRAY:
      if (LOWORD(lp) == WM_RBUTTONUP || LOWORD(lp) == WM_LBUTTONUP) ShowTrayMenu();
      return 0;
    case WM_COMMAND:
      switch (LOWORD(wp)) {
        case kCmdRestart:
          g_restartRequested = true;
          break;
        case kCmdOpenLog:
          ShellExecuteW(nullptr, L"open", LogPath().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
          break;
        case kCmdStopSelf:
          Log(L"сторож остановлен из меню, плеер продолжает работу");
          PostQuitMessage(0);
          break;
        case kCmdStopAll:
          Log(L"из меню: закрыть плеер и сторожа");
          KillPlayer(L"остановка из меню");
          PostQuitMessage(0);
          break;
      }
      return 0;
    case WM_ENDSESSION:  // выход из системы — ничего не перезапускаем
      if (wp) PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

// ---- команды из командной строки ----

int SignalAndWait(const wchar_t* eventName, bool killPlayer) {
  HANDLE ev = OpenEventW(EVENT_MODIFY_STATE, FALSE, eventName);
  if (ev) {
    SetEvent(ev);
    CloseHandle(ev);
  }
  // Ждём, пока сторож выйдет (мьютекс освободится).
  for (int i = 0; i < 40; ++i) {
    HANDLE m = OpenMutexW(SYNCHRONIZE, FALSE, kMutexName);
    if (!m) break;
    CloseHandle(m);
    Sleep(250);
  }
  if (killPlayer) {  // на случай, если сторож не работал
    for (int i = 0; i < 20; ++i) {
      HANDLE p = FindRunningPlayer();
      if (!p) break;
      TerminateProcess(p, 1);
      WaitForSingleObject(p, 2000);
      CloseHandle(p);
    }
  }
  return 0;
}

}  // namespace

int APIENTRY wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE, _In_ wchar_t*, _In_ int) {
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  g_dataDir = DataDir();
  g_appDir = AppDir();

  int argc = 0;
  wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  std::wstring arg = (argc > 1 && argv) ? argv[1] : L"";
  if (argv) LocalFree(argv);
  if (_wcsicmp(arg.c_str(), L"--stop") == 0) return SignalAndWait(kStopAllEvent, true);
  if (_wcsicmp(arg.c_str(), L"--stop-watchdog") == 0) return SignalAndWait(kStopSelfEvent, false);

  HANDLE mutex = CreateMutexW(nullptr, TRUE, kMutexName);
  if (!mutex || GetLastError() == ERROR_ALREADY_EXISTS) return 0;  // уже работает
  HANDLE stopAll = CreateEventW(nullptr, TRUE, FALSE, kStopAllEvent);
  HANDLE stopSelf = CreateEventW(nullptr, TRUE, FALSE, kStopSelfEvent);

  WNDCLASSW wc{};
  wc.lpfnWndProc = WndProc;
  wc.hInstance = instance;
  wc.lpszClassName = kWindowClass;
  RegisterClassW(&wc);
  g_window = CreateWindowW(kWindowClass, L"Signage Player Watchdog", 0, 0, 0, 0, 0, nullptr,
                           nullptr, instance, nullptr);
  g_taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  std::wstring playerPath = g_appDir + L"\\" + kPlayerExe;
  ExtractIconExW(playerPath.c_str(), 0, nullptr, &g_icon, 1);
  if (!g_icon) g_icon = LoadIconW(nullptr, IDI_APPLICATION);
  AddTrayIcon();

  const std::wstring playerBeat = g_dataDir + L"\\player.heartbeat";
  Log(L"сторож запущен");

  g_player = FindRunningPlayer();
  ULONGLONG startedAt = GetTickCount64();
  if (g_player) Log(L"подхвачен уже работающий плеер");

  ULONGLONG windowStart = GetTickCount64();
  int restartsInWindow = 0;
  ULONGLONG pauseUntil = 0;
  bool running = true;

  while (running) {
    ULONGLONG now = GetTickCount64();

    if (g_restartRequested) {
      g_restartRequested = false;
      KillPlayer(L"перезапуск из меню");
      restartsInWindow = 0;
      pauseUntil = 0;
    }

    if (!g_player && now >= pauseUntil) {
      if (now - windowStart > 60 * 1000) {
        windowStart = now;
        restartsInWindow = 0;
      }
      if (++restartsInWindow > kFastRestartLimit) {
        Log(L"плеер слишком часто падает — пауза %llu с", kBackoffMs / 1000);
        pauseUntil = now + kBackoffMs;
        restartsInWindow = 0;
        windowStart = pauseUntil;
      } else {
        g_player = LaunchPlayer();
        startedAt = now;
        if (!g_player) pauseUntil = now + 10 * 1000;
      }
    }

    // Зависание: плеер жив, но давно не подаёт пульс.
    if (g_player && now - startedAt > kStartupGraceMs && FileAgeMs(playerBeat) > kHangTimeoutMs) {
      KillPlayer(L"нет пульса больше 60 с (завис)");
    }

    HANDLE waits[3] = {stopAll, stopSelf, g_player};
    DWORD n = g_player ? 3 : 2;
    DWORD r = MsgWaitForMultipleObjects(n, waits, FALSE, kTickMs, QS_ALLINPUT);
    if (r == WAIT_OBJECT_0) {
      Log(L"команда --stop: закрыть плеер и сторожа");
      KillPlayer(L"остановка сторожа");
      break;
    }
    if (r == WAIT_OBJECT_0 + 1) {
      Log(L"команда --stop-watchdog: сторож остановлен, плеер продолжает работу");
      break;
    }
    if (g_player && r == WAIT_OBJECT_0 + 2) {
      DWORD code = 0;
      GetExitCodeProcess(g_player, &code);
      Log(L"плеер завершился, код 0x%08lX — перезапуск", code);
      CloseHandle(g_player);
      g_player = nullptr;
      Sleep(1000);
    }
    if (r == WAIT_OBJECT_0 + n) {
      MSG msg;
      while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
        if (msg.message == WM_QUIT) {
          running = false;
          break;
        }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
      }
    }
  }

  RemoveTrayIcon();
  if (g_player) CloseHandle(g_player);  // плеер не закрываем — его закрыли выше, если нужно
  if (g_window) DestroyWindow(g_window);
  Log(L"сторож остановлен");
  if (stopAll) CloseHandle(stopAll);
  if (stopSelf) CloseHandle(stopSelf);
  ReleaseMutex(mutex);
  CloseHandle(mutex);
  return 0;
}
