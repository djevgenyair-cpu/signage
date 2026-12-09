import Cocoa
import FlutterMacOS

/// Сторож на macOS — агенты launchd (см. macos/packaging):
///   com.simplesignage.signage-player            — запускает плеер при входе и перезапускает
///                                                 при закрытии или сбое (KeepAlive);
///   com.simplesignage.signage-player.hangcheck  — раз в 15 с проверяет пульс и закрывает
///                                                 зависший плеер, launchd запускает его снова.
/// Сторож выключен, пока существует файл [Watchdog.stopFile].
enum Watchdog {
  static let label = "com.simplesignage.signage-player"
  static let agentPlist = "/Library/LaunchAgents/\(label).plist"
  static let stopFile = "/private/tmp/signage-player-watchdog.stopped"

  static var installed: Bool { FileManager.default.fileExists(atPath: agentPlist) }
  static var runningUnderLaunchd: Bool {
    ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == label
  }
  static var enabled: Bool { !FileManager.default.fileExists(atPath: stopFile) }

  static func disable() {
    FileManager.default.createFile(atPath: stopFile, contents: nil)
  }

  /// Включает сторожа и просит launchd запустить плеер. true — если launchd принял команду.
  static func enableAndKickstart() -> Bool {
    try? FileManager.default.removeItem(atPath: stopFile)
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    p.arguments = ["kickstart", "gui/\(getuid())/\(label)"]
    do {
      try p.run()
      p.waitUntilExit()
      return p.terminationStatus == 0
    } catch {
      return false
    }
  }
}

@main
class AppDelegate: FlutterAppDelegate {
  override func applicationWillFinishLaunching(_ notification: Notification) {
    // Запуск из Finder или Dock: передаём плеер под присмотр launchd и выходим,
    // чтобы не было второй копии без сторожа.
    if Watchdog.installed && !Watchdog.runningUnderLaunchd {
      if Watchdog.enableAndKickstart() {
        exit(0)
      }
    }
    super.applicationWillFinishLaunching(notification)
  }

  override func applicationDidFinishLaunching(_ notification: Notification) {
    super.applicationDidFinishLaunching(notification)
    if Watchdog.installed { addWatchdogMenu() }
  }

  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return true
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }

  // MARK: меню «Сторож» в строке меню (в полноэкранном режиме — подвести курсор к верху экрана)

  private func addWatchdogMenu() {
    guard let mainMenu = NSApp.mainMenu else { return }
    let item = NSMenuItem(title: "Сторож", action: nil, keyEquivalent: "")
    let menu = NSMenu(title: "Сторож")
    menu.autoenablesItems = false
    let status = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    status.isEnabled = false
    status.tag = 1
    menu.addItem(status)
    menu.addItem(.separator())
    let stopSelf = NSMenuItem(
      title: "Остановить сторожа (плеер продолжит работу)",
      action: #selector(stopWatchdog), keyEquivalent: "")
    stopSelf.target = self
    stopSelf.tag = 2
    menu.addItem(stopSelf)
    let enable = NSMenuItem(title: "Включить сторожа", action: #selector(enableWatchdog), keyEquivalent: "")
    enable.target = self
    enable.tag = 3
    menu.addItem(enable)
    let stopAll = NSMenuItem(title: "Закрыть плеер и сторожа", action: #selector(stopAll), keyEquivalent: "")
    stopAll.target = self
    menu.addItem(stopAll)
    menu.delegate = self
    item.submenu = menu
    mainMenu.insertItem(item, at: min(1, mainMenu.items.count))
    refresh(menu)
  }

  private func refresh(_ menu: NSMenu) {
    let on = Watchdog.enabled && Watchdog.runningUnderLaunchd
    menu.item(withTag: 1)?.title = on ? "Сторож включён" : "Сторож выключен"
    menu.item(withTag: 2)?.isEnabled = on
    menu.item(withTag: 3)?.isEnabled = !on
  }

  @objc private func stopWatchdog() {
    Watchdog.disable()
  }

  @objc private func enableWatchdog() {
    if Watchdog.runningUnderLaunchd {
      try? FileManager.default.removeItem(atPath: Watchdog.stopFile)
    } else if Watchdog.enableAndKickstart() {
      exit(0)
    }
  }

  @objc private func stopAll() {
    Watchdog.disable()
    NSApp.terminate(nil)
  }
}

extension AppDelegate: NSMenuDelegate {
  func menuWillOpen(_ menu: NSMenu) {
    refresh(menu)
  }
}
