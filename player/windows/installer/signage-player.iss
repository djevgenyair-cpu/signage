; Установщик Signage Player для Windows (Inno Setup 6).
; Собирается в CI: iscc /DAppVersion=x.y.z /DSourceDir=<папка Release> signage-player.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\build\windows\x64\runner\Release"
#endif

[Setup]
AppId={{6B0E2B9C-3D1A-4E7F-9C55-5A1F2E7C8D41}
AppName=Signage Player
AppVersion={#AppVersion}
AppPublisher=Simple Signage
DefaultDirName={autopf}\Signage Player
DefaultGroupName=Signage Player
DisableProgramGroupPage=yes
OutputBaseFilename=signage-player-setup-{#AppVersion}
OutputDir=output
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
UninstallDisplayIcon={app}\signage_player.exe
SetupIconFile=..\runner\resources\app_icon.ico
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Запускать плеер при входе в Windows (со сторожем: перезапуск при закрытии, сбое и зависании)"; GroupDescription: "Дополнительно:"
Name: "desktopicon"; Description: "Ярлык на рабочем столе"; GroupDescription: "Дополнительно:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Все ярлыки запускают сторожа, а он — плеер.
Name: "{group}\Signage Player"; Filename: "{app}\signage_watchdog.exe"; IconFilename: "{app}\signage_player.exe"
Name: "{group}\Остановить сторожа (плеер продолжит работу)"; Filename: "{app}\signage_watchdog.exe"; Parameters: "--stop-watchdog"; IconFilename: "{app}\signage_player.exe"
Name: "{group}\Закрыть плеер и сторожа"; Filename: "{app}\signage_watchdog.exe"; Parameters: "--stop"; IconFilename: "{app}\signage_player.exe"
Name: "{group}\Удалить Signage Player"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Signage Player"; Filename: "{app}\signage_watchdog.exe"; IconFilename: "{app}\signage_player.exe"; Tasks: desktopicon
Name: "{commonstartup}\Signage Player"; Filename: "{app}\signage_watchdog.exe"; IconFilename: "{app}\signage_player.exe"; Tasks: autostart

[Run]
; Автопоиск сервера: разрешаем плееру принимать ответы сервера из локальной сети,
; иначе при первом поиске Windows покажет на экране запрос брандмауэра.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Signage Player Discovery"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Signage Player Discovery"" dir=in action=allow program=""{app}\signage_player.exe"" protocol=UDP remoteip=localsubnet"; Flags: runhidden waituntilterminated
Filename: "{app}\signage_watchdog.exe"; Description: "Запустить Signage Player"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\signage_watchdog.exe"; Parameters: "--stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopPlayer"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Signage Player Discovery"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveDiscoveryFirewall"

[Code]
{ Перед обновлением останавливаем сторожа и плеер, иначе файлы заняты,
  а сторож перезапустит закрытый установщиком плеер. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Exe: String;
begin
  Result := '';
  Exe := ExpandConstant('{app}\signage_watchdog.exe');
  if FileExists(Exe) then
    Exec(Exe, '--stop', '', SW_HIDE, ewWaitUntilTerminated, Code)
  else
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM signage_player.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;
