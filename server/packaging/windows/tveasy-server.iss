; Установщик сервера TVEasy для Windows (Inno Setup 6).
; Ожидает подготовленную папку (см. .github/workflows/server-packages.yml):
;   <StageDir>\node.exe, <StageDir>\tveasy-server.exe (WinSW), <StageDir>\server\...
; iscc /DAppVersion=x.y.z /DStageDir=<папка> tveasy-server.iss
; Тихая установка: tveasy-server-setup.exe /VERYSILENT /PORT=8080 /ADMINLOGIN=admin /ADMINPASSWORD=секрет

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "stage"
#endif
#define ServiceExe "tveasy-server.exe"
#define FirewallRule "TVEasy Server"
; Автопоиск сервера плеерами в локальной сети (UDP, порт фиксированный — см. server/src/discovery.js).
#define DiscoveryRule "TVEasy Server Discovery"
#define DiscoveryPort "41980"

[Setup]
AppId={{9F3C1A52-7B4E-4C1D-A8E2-3D5B6F7A9C10}
AppName=TVEasy Server
AppVersion={#AppVersion}
AppPublisher=TVEasy
; Прежние имена: TVIZION Server (0.6.0) и Signage Server (0.5.1 и раньше). AppId прежний, поэтому установщик
; находит старую версию, а папку программы, данные и службу переводит на новые имена (см. [Code]).
DefaultDirName={code:DefaultDir}
UsePreviousAppDir=no
DefaultGroupName=TVEasy Server
UsePreviousGroup=no
DisableProgramGroupPage=yes
OutputBaseFilename=tveasy-server-setup-{#AppVersion}
OutputDir=output
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
WizardStyle=modern
UninstallDisplayName=TVEasy Server
UninstallDisplayIcon={app}\tveasy-server.ico
SetupIconFile=tveasy-server.ico

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "tveasy-server.ico"; DestDir: "{app}"; Flags: ignoreversion

[Dirs]
Name: "{code:DataDir}"
Name: "{code:DataDir}\logs"

[InstallDelete]
; Группы в меню «Пуск» от версий до переименований.
Type: filesandordirs; Name: "{commonprograms}\TVIZION Server"
Type: filesandordirs; Name: "{commonprograms}\Signage Server"
; Если старая версия стояла в своей папке, новая ставится туда же.
Type: files; Name: "{app}\tvizion-server.*"
Type: files; Name: "{app}\signage-server.*"

[Icons]
Name: "{group}\Админ-панель TVEasy"; Filename: "http://localhost:{code:GetPort}/"; IconFilename: "{app}\tveasy-server.ico"
Name: "{group}\Папка данных"; Filename: "{code:DataDir}"
Name: "{group}\Удалить TVEasy Server"; Filename: "{uninstallexe}"

[Run]
Filename: "http://localhost:{code:GetPort}/"; Description: "Открыть админ-панель"; Flags: shellexec postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\{#ServiceExe}"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"
Filename: "{app}\{#ServiceExe}"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#FirewallRule}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveFirewall"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#DiscoveryRule}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveDiscoveryFirewall"

[UninstallDelete]
Type: files; Name: "{app}\tveasy-server.xml"

[Code]
var
  SettingsPage: TInputQueryWizardPage;
  ConfigExists: Boolean;
  PreviousDir: String;  { папка установленной версии, пусто — первая установка }
  OldConfig: AnsiString;

{ Папка установленной версии из записи об удалении (AppId у всех версий один). }
function FindPreviousDir(): String;
begin
  if not RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{9F3C1A52-7B4E-4C1D-A8E2-3D5B6F7A9C10}_is1',
                             'InstallLocation', Result) then
    Result := '';
  Result := RemoveBackslashUnlessRoot(Result);
end;

{ Стандартная ли это папка программы прежнего имени. }
function IsOldDefaultDir(Dir: String): Boolean;
begin
  Result := (CompareText(Dir, ExpandConstant('{autopf}\TVIZION Server')) = 0) or
            (CompareText(Dir, ExpandConstant('{autopf}\Signage Server')) = 0);
end;

{ Свою папку пользователя сохраняем, стандартную старую заменяем на новую. }
function DefaultDir(Param: String): String;
begin
  Result := FindPreviousDir();
  if (Result = '') or IsOldDefaultDir(Result) then
    Result := ExpandConstant('{autopf}\TVEasy Server');
end;

{ Папка данных прежней версии, пусто — нет. Сначала более новая. }
function OldDataDir(): String;
begin
  Result := ExpandConstant('{commonappdata}\TVIZION Server');
  if FileExists(Result + '\signage.db') then Exit;
  Result := ExpandConstant('{commonappdata}\Signage Server');
  if not FileExists(Result + '\signage.db') then Result := '';
end;

{ Папка данных. Если старую переименовать не удалось, сервер работает с ней, данные не теряются. }
function DataDir(Param: String): String;
begin
  Result := ExpandConstant('{commonappdata}\TVEasy Server');
  if (OldDataDir() <> '') and not FileExists(Result + '\signage.db') then
    Result := OldDataDir();
end;

function ConfigPath(): String;
begin
  Result := ExpandConstant('{app}\tveasy-server.xml');
end;

{ Конфиг установленной версии: новый, а если его нет — от прежних имён. Пусто, если нет обоих. }
function PreviousConfigPath(): String;
begin
  Result := '';
  if FileExists(ConfigPath()) then
    Result := ConfigPath()
  else if PreviousDir <> '' then
  begin
    if FileExists(PreviousDir + '\tveasy-server.xml') then
      Result := PreviousDir + '\tveasy-server.xml'
    else if FileExists(PreviousDir + '\tvizion-server.xml') then
      Result := PreviousDir + '\tvizion-server.xml'
    else if FileExists(PreviousDir + '\signage-server.xml') then
      Result := PreviousDir + '\signage-server.xml';
  end;
end;

function GetPort(Param: String): String;
begin
  Result := Trim(SettingsPage.Values[0]);
end;

function GetLogin(): String;
begin
  Result := Trim(SettingsPage.Values[1]);
end;

procedure InitializeWizard();
begin
  PreviousDir := FindPreviousDir();
  SettingsPage := CreateInputQueryPage(wpSelectDir,
    'Настройки сервера', 'Порт, e-mail и пароль админ-панели',
    'Плееры и браузер будут подключаться к этому компьютеру по указанному порту. ' +
    'E-mail и пароль — это вход в админ-панель и аккаунт на портале лицензий: по ним сервер получает ' +
    'купленные лицензии экранов, при первом входе на почту придёт код подтверждения. ' +
    'Логин и пароль потом можно сменить в админ-панели (Настройки). ' +
    'При обновлении оставьте пароль пустым — сохранятся прежние логин и пароль; ' +
    'новый пароль здесь заменит и тот, что задан в админ-панели (сброс забытого).');
  SettingsPage.Add('Порт:', False);
  SettingsPage.Add('E-mail администратора (логин):', False);
  SettingsPage.Add('Пароль администратора:', True);
  SettingsPage.Add('Пароль ещё раз:', True);
  SettingsPage.Values[0] := ExpandConstant('{param:PORT|' + GetPreviousData('Port', '8080') + '}');
  { Тихая установка: setup.exe /VERYSILENT /PORT=8080 /ADMINLOGIN=you@example.com /ADMINPASSWORD=секрет }
  SettingsPage.Values[1] := ExpandConstant('{param:ADMINLOGIN|' + GetPreviousData('Login', '') + '}');
  if WizardSilent() and (Trim(SettingsPage.Values[1]) = '') then SettingsPage.Values[1] := 'admin';
  SettingsPage.Values[2] := ExpandConstant('{param:ADMINPASSWORD|}');
  SettingsPage.Values[3] := SettingsPage.Values[2];
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Port', GetPort(''));
  SetPreviousData(PreviousDataKey, 'Login', GetLogin());
end;

function XmlEscape(S: String): String;
begin
  Result := S;
  StringChangeEx(Result, '&', '&amp;', True);
  StringChangeEx(Result, '<', '&lt;', True);
  StringChangeEx(Result, '>', '&gt;', True);
  StringChangeEx(Result, '"', '&quot;', True);
end;

{ Достаёт значение переменной из прежнего конфига (в виде XML), чтобы сохранить его при обновлении. }
function ExistingEnv(Name: String): String;
var
  S: String;
  P: Integer;
  Marker: String;
begin
  Result := '';
  { Читаем один раз: при обновлении старая папка удаляется раньше, чем пишется новый конфиг. }
  if (OldConfig = '') and ((PreviousConfigPath() = '') or not LoadStringFromFile(PreviousConfigPath(), OldConfig)) then Exit;
  S := String(OldConfig);
  Marker := 'name="' + Name + '" value="';
  P := Pos(Marker, S);
  if P = 0 then Exit;
  S := Copy(S, P + Length(Marker), MaxInt);
  P := Pos('"', S);
  if P > 0 then Result := Copy(S, 1, P - 1);
end;

{ Логин из прежнего конфига; у версий без логина — admin. }
function ExistingLogin(): String;
begin
  Result := ExistingEnv('ADMIN_LOGIN');
  if Result = '' then Result := 'admin';
end;

function IsValidLogin(S: String): Boolean;
var
  I: Integer;
  C: Char;
begin
  Result := (Length(S) >= 1) and (Length(S) <= 64);
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if not (((C >= 'a') and (C <= 'z')) or ((C >= 'A') and (C <= 'Z')) or ((C >= '0') and (C <= '9')) or
            (C = '.') or (C = '_') or (C = '-') or (C = '@') or (C = '+')) then
      Result := False;
  end;
end;

function IsAsciiPassword(S: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to Length(S) do
    if (Ord(S[I]) < 33) or (Ord(S[I]) > 126) then
      Result := False;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Port: Integer;
begin
  Result := True;
  if CurPageID = SettingsPage.ID then
  begin
    ConfigExists := PreviousConfigPath() <> '';
    Port := StrToIntDef(GetPort(''), 0);
    if (Port < 1) or (Port > 65535) then
    begin
      MsgBox('Укажите порт от 1 до 65535.', mbError, MB_OK);
      Result := False;
    end
    else if not IsValidLogin(Trim(SettingsPage.Values[1])) then
    begin
      MsgBox('Укажите e-mail: до 64 символов — латинские буквы, цифры и знаки . _ - + @', mbError, MB_OK);
      Result := False;
    end
    else if (Pos('@', SettingsPage.Values[1]) = 0) and not WizardSilent() and
            (MsgBox('Логин без e-mail: лицензии экранов не привяжутся к аккаунту, будет работать 1 бесплатный экран. Продолжить?',
                    mbConfirmation, MB_YESNO) <> IDYES) then
    begin
      Result := False;
    end
    else if SettingsPage.Values[2] <> SettingsPage.Values[3] then
    begin
      MsgBox('Пароли не совпадают.', mbError, MB_OK);
      Result := False;
    end
    else if (SettingsPage.Values[2] = '') and not ConfigExists then
    begin
      MsgBox('Задайте пароль администратора.', mbError, MB_OK);
      Result := False;
    end
    else if (SettingsPage.Values[2] = '') and (CompareText(Trim(SettingsPage.Values[1]), ExistingLogin()) <> 0) then
    begin
      MsgBox('Чтобы сменить логин при обновлении, введите и пароль. ' +
             'Или смените логин в админ-панели (Настройки).', mbError, MB_OK);
      Result := False;
    end
    else if (SettingsPage.Values[2] <> '') and (Length(SettingsPage.Values[2]) < 4) then
    begin
      MsgBox('Пароль должен быть не короче 4 символов.', mbError, MB_OK);
      Result := False;
    end
    else if not IsAsciiPassword(SettingsPage.Values[2]) then
    begin
      MsgBox('В пароле допустимы только латинские буквы, цифры и знаки, без пробелов.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

procedure WriteConfig();
var
  Login, Password, Data, Xml: String;
begin
  if SettingsPage.Values[2] <> '' then
  begin
    Login := XmlEscape(GetLogin());
    Password := XmlEscape(SettingsPage.Values[2]);
  end
  else
  begin
    { Обновление без нового пароля: прежние значения (уже экранированы в XML). }
    Login := ExistingEnv('ADMIN_LOGIN');
    if Login = '' then Login := 'admin';
    Password := ExistingEnv('ADMIN_PASSWORD');
  end;
  Data := DataDir('');
  Xml :=
    '<service>' + #13#10 +
    '  <id>TveasyServer</id>' + #13#10 +
    '  <name>TVEasy Server</name>' + #13#10 +
    '  <description>TVEasy Server: admin panel, player API, media files.</description>' + #13#10 +
    '  <executable>%BASE%\node.exe</executable>' + #13#10 +
    '  <arguments>"%BASE%\server\src\index.js"</arguments>' + #13#10 +
    '  <workingdirectory>%BASE%\server</workingdirectory>' + #13#10 +
    '  <env name="PORT" value="' + GetPort('') + '"/>' + #13#10 +
    '  <env name="DATA_DIR" value="' + XmlEscape(Data) + '"/>' + #13#10 +
    '  <env name="ADMIN_LOGIN" value="' + Login + '"/>' + #13#10 +
    '  <env name="ADMIN_PASSWORD" value="' + Password + '"/>' + #13#10 +
    '  <startmode>Automatic</startmode>' + #13#10 +
    '  <onfailure action="restart" delay="5 sec"/>' + #13#10 +
    '  <resetfailure>1 hour</resetfailure>' + #13#10 +
    '  <logpath>' + XmlEscape(Data) + '\logs</logpath>' + #13#10 +
    '  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>' + #13#10 +
    '</service>' + #13#10;
  SaveStringToFile(ConfigPath(), Xml, False);
end;

function RunHidden(Exe, Params: String): Integer;
begin
  if not Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, Result) then
    Result := -1;
end;

procedure RemoveService(Exe: String);
begin
  if FileExists(Exe) then
  begin
    RunHidden(Exe, 'stop');
    RunHidden(Exe, 'uninstall');
  end;
end;

{ Переименовывает папку данных прежней версии. Служба уже остановлена, но файлы
  освобождаются не мгновенно, поэтому несколько попыток. }
procedure MigrateData();
var
  OldDir, NewDir: String;
  I: Integer;
begin
  OldDir := OldDataDir();
  NewDir := ExpandConstant('{commonappdata}\TVEasy Server');
  if (OldDir = '') or FileExists(NewDir + '\signage.db') then Exit;
  { Пустая папка могла остаться от прерванной установки. }
  RemoveDir(NewDir + '\logs');
  RemoveDir(NewDir);
  for I := 1 to 10 do
  begin
    if RenameFile(OldDir, NewDir) then
    begin
      Log('Данные перенесены: ' + NewDir);
      Exit;
    end;
    Sleep(1000);
  end;
  Log('Папку данных переименовать не удалось, остаётся ' + OldDir);
end;

{ Перед копированием файлов останавливаем работающую службу (обновление). }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  ExistingEnv('ADMIN_LOGIN');  { запоминаем прежний конфиг, пока он на месте }
  RemoveService(ExpandConstant('{app}\{#ServiceExe}'));
  if PreviousDir <> '' then
  begin
    RemoveService(PreviousDir + '\{#ServiceExe}');
    RemoveService(PreviousDir + '\tvizion-server.exe');
    RemoveService(PreviousDir + '\signage-server.exe');
  end;
  MigrateData();
end;

{ Убирает программу и правила брандмауэра прежних имён. Данные лежат отдельно. }
procedure RemoveOldVersion();
begin
  RunHidden(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="TVIZION Server"');
  RunHidden(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="TVIZION Server Discovery"');
  RunHidden(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="Signage Server"');
  RunHidden(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="Signage Server Discovery"');
  if IsOldDefaultDir(PreviousDir) and (CompareText(PreviousDir, ExpandConstant('{app}')) <> 0) then
    DelTree(PreviousDir, True, True, True);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Svc, Cfg: String;
begin
  if CurStep = ssPostInstall then
  begin
    WriteConfig();
    RemoveOldVersion();
    Svc := ExpandConstant('{app}\{#ServiceExe}');
    Cfg := ConfigPath();
    { Конфиг с паролем — только для SYSTEM и администраторов. }
    RunHidden(ExpandConstant('{sys}\icacls.exe'),
      '"' + Cfg + '" /inheritance:r /grant:r *S-1-5-18:F *S-1-5-32-544:F');
    RunHidden(ExpandConstant('{sys}\netsh.exe'),
      'advfirewall firewall delete rule name="{#FirewallRule}"');
    RunHidden(ExpandConstant('{sys}\netsh.exe'),
      'advfirewall firewall add rule name="{#FirewallRule}" dir=in action=allow protocol=TCP localport=' + GetPort(''));
    RunHidden(ExpandConstant('{sys}\netsh.exe'),
      'advfirewall firewall delete rule name="{#DiscoveryRule}"');
    { Только локальная подсеть: отвечать на поиск из интернета незачем. }
    RunHidden(ExpandConstant('{sys}\netsh.exe'),
      'advfirewall firewall add rule name="{#DiscoveryRule}" dir=in action=allow protocol=UDP localport={#DiscoveryPort} remoteip=localsubnet');
    if RunHidden(Svc, 'install') <> 0 then
      MsgBox('Не удалось зарегистрировать службу TVEasy Server.', mbError, MB_OK)
    else
      RunHidden(Svc, 'start');
  end;
end;
