; Установщик сервера TVIZION для Windows (Inno Setup 6).
; Ожидает подготовленную папку (см. .github/workflows/server-packages.yml):
;   <StageDir>\node.exe, <StageDir>\signage-server.exe (WinSW), <StageDir>\server\...
; iscc /DAppVersion=x.y.z /DStageDir=<папка> signage-server.iss
; Тихая установка: signage-server-setup.exe /VERYSILENT /PORT=8080 /ADMINLOGIN=admin /ADMINPASSWORD=секрет

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "stage"
#endif
#define ServiceExe "signage-server.exe"
#define FirewallRule "Signage Server"
; Автопоиск сервера плеерами в локальной сети (UDP, порт фиксированный — см. server/src/discovery.js).
#define DiscoveryRule "Signage Server Discovery"
#define DiscoveryPort "41980"

[Setup]
AppId={{9F3C1A52-7B4E-4C1D-A8E2-3D5B6F7A9C10}
AppName=TVIZION Server
AppVersion={#AppVersion}
AppPublisher=TVIZION
; Папки программы и данных, id службы и правила брандмауэра сохраняют прежние имена:
; по ним обновление находит установленный сервер и его данные.
DefaultDirName={autopf}\Signage Server
DefaultGroupName=TVIZION Server
UsePreviousGroup=no
DisableProgramGroupPage=yes
OutputBaseFilename=signage-server-setup-{#AppVersion}
OutputDir=output
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
WizardStyle=modern
UninstallDisplayName=TVIZION Server
UninstallDisplayIcon={app}\signage-server.ico
SetupIconFile=signage-server.ico

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "signage-server.ico"; DestDir: "{app}"; Flags: ignoreversion

[Dirs]
Name: "{commonappdata}\Signage Server"
Name: "{commonappdata}\Signage Server\logs"

[InstallDelete]
; Группа в меню «Пуск» от версий до переименования (0.5.1 и раньше).
Type: filesandordirs; Name: "{commonprograms}\Signage Server"

[Icons]
Name: "{group}\Админ-панель TVIZION"; Filename: "http://localhost:{code:GetPort}/"; IconFilename: "{app}\signage-server.ico"
Name: "{group}\Папка данных"; Filename: "{commonappdata}\Signage Server"
Name: "{group}\Удалить TVIZION Server"; Filename: "{uninstallexe}"

[Run]
Filename: "http://localhost:{code:GetPort}/"; Description: "Открыть админ-панель"; Flags: shellexec postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\{#ServiceExe}"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"
Filename: "{app}\{#ServiceExe}"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#FirewallRule}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveFirewall"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#DiscoveryRule}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveDiscoveryFirewall"

[UninstallDelete]
Type: files; Name: "{app}\signage-server.xml"

[Code]
var
  SettingsPage: TInputQueryWizardPage;
  ConfigExists: Boolean;

function ConfigPath(): String;
begin
  Result := ExpandConstant('{app}\signage-server.xml');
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
  Xml: AnsiString;
  S: String;
  P: Integer;
  Marker: String;
begin
  Result := '';
  if not LoadStringFromFile(ConfigPath(), Xml) then Exit;
  S := String(Xml);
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
    ConfigExists := FileExists(ConfigPath());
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
  Login, Password, DataDir, Xml: String;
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
  DataDir := ExpandConstant('{commonappdata}\Signage Server');
  Xml :=
    '<service>' + #13#10 +
    '  <id>SignageServer</id>' + #13#10 +
    '  <name>TVIZION Server</name>' + #13#10 +
    '  <description>TVIZION Server: admin panel, player API, media files.</description>' + #13#10 +
    '  <executable>%BASE%\node.exe</executable>' + #13#10 +
    '  <arguments>"%BASE%\server\src\index.js"</arguments>' + #13#10 +
    '  <workingdirectory>%BASE%\server</workingdirectory>' + #13#10 +
    '  <env name="PORT" value="' + GetPort('') + '"/>' + #13#10 +
    '  <env name="DATA_DIR" value="' + XmlEscape(DataDir) + '"/>' + #13#10 +
    '  <env name="ADMIN_LOGIN" value="' + Login + '"/>' + #13#10 +
    '  <env name="ADMIN_PASSWORD" value="' + Password + '"/>' + #13#10 +
    '  <startmode>Automatic</startmode>' + #13#10 +
    '  <onfailure action="restart" delay="5 sec"/>' + #13#10 +
    '  <resetfailure>1 hour</resetfailure>' + #13#10 +
    '  <logpath>' + XmlEscape(DataDir) + '\logs</logpath>' + #13#10 +
    '  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>' + #13#10 +
    '</service>' + #13#10;
  SaveStringToFile(ConfigPath(), Xml, False);
end;

function RunHidden(Exe, Params: String): Integer;
begin
  if not Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, Result) then
    Result := -1;
end;

{ Перед копированием файлов останавливаем работающую службу (обновление). }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Svc: String;
begin
  Result := '';
  Svc := ExpandConstant('{app}\{#ServiceExe}');
  if FileExists(Svc) then
  begin
    RunHidden(Svc, 'stop');
    RunHidden(Svc, 'uninstall');
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Svc, Cfg: String;
begin
  if CurStep = ssPostInstall then
  begin
    WriteConfig();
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
      MsgBox('Не удалось зарегистрировать службу TVIZION Server.', mbError, MB_OK)
    else
      RunHidden(Svc, 'start');
  end;
end;
