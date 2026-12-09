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
Name: "autostart"; Description: "Запускать плеер при входе в Windows"; GroupDescription: "Дополнительно:"
Name: "desktopicon"; Description: "Ярлык на рабочем столе"; GroupDescription: "Дополнительно:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Signage Player"; Filename: "{app}\signage_player.exe"
Name: "{group}\Удалить Signage Player"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Signage Player"; Filename: "{app}\signage_player.exe"; Tasks: desktopicon
Name: "{commonstartup}\Signage Player"; Filename: "{app}\signage_player.exe"; Tasks: autostart

[Run]
Filename: "{app}\signage_player.exe"; Description: "Запустить Signage Player"; Flags: nowait postinstall skipifsilent
