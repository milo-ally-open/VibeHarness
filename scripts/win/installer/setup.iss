; Compiled with the pinned Inno Setup toolchain by packageRunner.
[Setup]
AppId=VibeHarness.Desktop
AppName=VibeHarness
AppVersion={#AppVersion}
AppPublisher=VibeHarness
DefaultDirName={code:DefaultInstallDir}
AppendDefaultDirName=no
DefaultGroupName=VibeHarness
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
AllowNoIcons=yes
Uninstallable=not IsTaskSelected('portable')
CreateUninstallRegKey=not IsTaskSelected('portable')
ArchitecturesAllowed={#TargetArch}
ArchitecturesInstallIn64BitMode={#TargetArch}
UninstallDisplayIcon={app}\VibeHarness.exe
SetupIconFile={#AppIcon}
Compression=none
SolidCompression=no
ArchiveExtraction=enhanced/nopassword
DiskSpanning=no
CloseApplications=yes
RestartApplications=no
WizardStyle=modern
#ifdef SignedRelease
SignTool=release
SignedUninstaller=yes
#endif

[Tasks]
Name: "portable"; Description: "Portable installation (no Start menu entry or uninstaller)"; Flags: unchecked
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#ArchiveFile}"; DestName: "payload.7z"; Flags: dontcopy noencryption
Source: "{tmp}\payload.7z"; DestDir: "{app}"; Flags: external extractarchive recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{group}\VibeHarness"; Filename: "{app}\VibeHarness.exe"; Check: not IsTaskSelected('portable')
Name: "{group}\{cm:UninstallProgram,VibeHarness}"; Filename: "{uninstallexe}"; Check: not IsTaskSelected('portable')
Name: "{autodesktop}\VibeHarness"; Filename: "{app}\VibeHarness.exe"; Tasks: desktopicon; Check: not IsTaskSelected('portable')

[Run]
Filename: "{app}\VibeHarness.exe"; Description: "{cm:LaunchProgram,VibeHarness}"; Flags: nowait postinstall skipifsilent

[Code]
function DefaultInstallDir(Param: String): String;
var
  SourceDirectory: String;
begin
  SourceDirectory := GetEnv('VIBEHARNESS_INSTALLER_SOURCE_DIR');
  if SourceDirectory <> '' then
    Result := AddBackslash(SourceDirectory) + 'VibeHarness'
  else if IsAdminInstallMode then
    Result := ExpandConstant('{autopf}\VibeHarness')
  else
    Result := ExpandConstant('{localappdata}\VibeHarness');
end;

function OpenAccessFile(const FileName: String; DesiredAccess, ShareMode: LongWord; SecurityAttributes: Integer;
  CreationDisposition, Flags: LongWord; TemplateFile: Integer): Integer;
  external 'CreateFileW@kernel32.dll stdcall';
function CloseAccessHandle(Handle: Integer): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

var
  DestinationError: String;

function CanWriteDestination(const DirectoryName: String): Boolean;
var
  Probe, Existing: String;
  Handle: Integer;
  Existed: Boolean;
  I, ErrorCode: Integer;
begin
  Result := False;
  DestinationError := '';
  Log('Checking installation destination: ' + DirectoryName);
  Existed := DirExists(DirectoryName);
  if not Existed then
    if not ForceDirectories(DirectoryName) then begin
      Log('Cannot create destination: ' + DirectoryName);
      DestinationError := 'The folder could not be created.';
      Exit;
    end;
  { CREATE_NEW and DELETE_ON_CLOSE keep the probe private and ensure the
    handle itself cleans it up. Do not require a second path-based deletion. }
  Probe := AddBackslash(DirectoryName) + '.vh-access-' +
    IntToStr(Random(2147483647)) + '.tmp';
  Handle := OpenAccessFile(Probe, $40010000, 7, 0, 1, $04000100, 0);
  if Handle = -1 then begin
    { Some managed folders allow file creation but deny DELETE_ON_CLOSE.
      Test ordinary creation before rejecting the destination. }
    Handle := OpenAccessFile(Probe, $40000000, 7, 0, 1, $100, 0);
    if Handle <> -1 then begin
      CloseAccessHandle(Handle);
      if not DeleteFile(Probe) then Log('Could not remove access probe: ' + Probe);
      Result := True;
    end;
  end;
  if Result then begin
    { The fallback handle has already been closed. }
  end else if Handle <> -1 then begin
    CloseAccessHandle(Handle);
    Result := True;
  end else begin
    I := DLLGetLastError;
    DestinationError := SysErrorMessage(I) + ' (' + IntToStr(I) + ')';
    Log('Cannot create destination probe in: ' + DirectoryName + ': ' + DestinationError);
  end;
  { Existing files must also be replaceable, including files held open by a
    running installation. Opening with OPEN_EXISTING does not change them. }
  if Result then
    for I := 0 to 2 do begin
      case I of
        0: Existing := AddBackslash(DirectoryName) + 'chrome_100_percent.pak';
        1: Existing := AddBackslash(DirectoryName) + 'VibeHarness.exe';
        2: Existing := AddBackslash(DirectoryName) + 'resources.pak';
      end;
      if FileExists(Existing) then begin
        Handle := OpenAccessFile(Existing, $40010000, 7, 0, 3, $80, 0);
        if Handle = -1 then begin
          ErrorCode := DLLGetLastError;
          DestinationError := 'Cannot replace ' + Existing + ': ' +
            SysErrorMessage(ErrorCode) + ' (' + IntToStr(ErrorCode) + ')';
          Log(DestinationError);
          Result := False;
          Break;
        end;
        CloseAccessHandle(Handle);
      end;
    end;
  if not Existed then RemoveDir(DirectoryName);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpSelectDir then begin
    Result := CanWriteDestination(WizardDirValue);
    if not Result then
      SuppressibleMsgBox('Setup cannot write to ' + WizardDirValue + '.' + #13#10 +
        DestinationError + #13#10 + 'Choose another folder or restart Setup with administrator permissions.',
        mbError, MB_OK, IDOK);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  { Reserve space for the separator and Setup's temporary file suffix. }
  if Length(WizardDirValue) + 1 + {#MaxRelativePath} + 12 > 259 then
    Result := 'The selected folder is too long for the bundled files. Please go back and choose a shorter folder.'
  else if not CanWriteDestination(WizardDirValue) then
    Result := 'Setup cannot write to or replace files in ' + WizardDirValue +
      '. ' + DestinationError + ' Close running VibeHarness instances or choose a writable folder.';
  if Result = '' then begin
    { Make the bundled archive available to the external extractarchive entry. }
    ExtractTemporaryFile('payload.7z');
  end;
end;
