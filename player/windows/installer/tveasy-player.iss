; Установщик TVEasy Player для Windows (Inno Setup 6).
; Собирается в CI: iscc /DAppVersion=x.y.z /DSourceDir=<папка Release> tveasy-player.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\build\windows\x64\runner\Release"
#endif

[Setup]
AppId={{6B0E2B9C-3D1A-4E7F-9C55-5A1F2E7C8D41}
AppName=TVEasy Player
AppVersion={#AppVersion}
AppPublisher=TVEasy
; Прежние имена: TVIZION Player (0.6.0) и Signage Player (0.5.1 и раньше). AppId тот же, поэтому старая
; версия заменяется, а её папка, ярлыки и автозапуск убираются (см. [InstallDelete] и [Code]).
DefaultDirName={autopf}\TVEasy Player
UsePreviousAppDir=no
DefaultGroupName=TVEasy Player
UsePreviousGroup=no
DisableProgramGroupPage=yes
OutputBaseFilename=tveasy-player-setup-{#AppVersion}
OutputDir=output
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
UninstallDisplayIcon={app}\tveasy_player.exe
SetupIconFile=..\runner\resources\app_icon.ico
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Запускать плеер при входе в Windows (со сторожем: перезапуск при закрытии, сбое и зависании)"; GroupDescription: "Дополнительно:"
Name: "desktopicon"; Description: "Ярлык на рабочем столе"; GroupDescription: "Дополнительно:"

[InstallDelete]
Type: files; Name: "{commonstartup}\TVIZION Player.lnk"
Type: files; Name: "{commonstartup}\Signage Player.lnk"
Type: files; Name: "{autodesktop}\TVIZION Player.lnk"
Type: files; Name: "{autodesktop}\Signage Player.lnk"
Type: filesandordirs; Name: "{commonprograms}\TVIZION Player"
Type: filesandordirs; Name: "{commonprograms}\Signage Player"
Type: filesandordirs; Name: "{autopf}\TVIZION Player"
Type: filesandordirs; Name: "{autopf}\Signage Player"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Все ярлыки запускают сторожа, а он — плеер.
Name: "{group}\TVEasy Player"; Filename: "{app}\tveasy_watchdog.exe"; IconFilename: "{app}\tveasy_player.exe"
Name: "{group}\Остановить сторожа (плеер продолжит работу)"; Filename: "{app}\tveasy_watchdog.exe"; Parameters: "--stop-watchdog"; IconFilename: "{app}\tveasy_player.exe"
Name: "{group}\Закрыть плеер и сторожа"; Filename: "{app}\tveasy_watchdog.exe"; Parameters: "--stop"; IconFilename: "{app}\tveasy_player.exe"
Name: "{group}\Удалить TVEasy Player"; Filename: "{uninstallexe}"
Name: "{autodesktop}\TVEasy Player"; Filename: "{app}\tveasy_watchdog.exe"; IconFilename: "{app}\tveasy_player.exe"; Tasks: desktopicon
Name: "{commonstartup}\TVEasy Player"; Filename: "{app}\tveasy_watchdog.exe"; IconFilename: "{app}\tveasy_player.exe"; Tasks: autostart

[Run]
; Автопоиск сервера: разрешаем плееру принимать ответы сервера из локальной сети,
; иначе при первом поиске Windows покажет на экране запрос брандмауэра.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""TVEasy Player Discovery"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""TVEasy Player Discovery"" dir=in action=allow program=""{app}\tveasy_player.exe"" protocol=UDP remoteip=localsubnet"; Flags: runhidden waituntilterminated
Filename: "{app}\tveasy_watchdog.exe"; Description: "Запустить TVEasy Player"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\tveasy_watchdog.exe"; Parameters: "--stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopPlayer"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""TVEasy Player Discovery"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveDiscoveryFirewall"

[Code]
{ Перед обновлением останавливаем сторожа и плеер, иначе файлы заняты,
  а сторож перезапустит закрытый установщиком плеер. }
procedure StopPlayer(Dir, Name: String);
var
  Code: Integer;
begin
  if FileExists(Dir + '\' + Name + '_watchdog.exe') then
    Exec(Dir + '\' + Name + '_watchdog.exe', '--stop', '', SW_HIDE, ewWaitUntilTerminated, Code)
  else
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM ' + Name + '_player.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  StopPlayer(ExpandConstant('{app}'), 'tveasy');
  StopPlayer(ExpandConstant('{autopf}\TVIZION Player'), 'tvizion');
  StopPlayer(ExpandConstant('{autopf}\Signage Player'), 'signage');
  Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="TVIZION Player Discovery"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="Signage Player Discovery"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;
