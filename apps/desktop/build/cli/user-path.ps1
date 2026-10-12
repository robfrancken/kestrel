# Adds a folder to, or removes it from, the user's PATH (HKCU\Environment), for the Windows installer's command-line
# launcher (build/installer.nsh, CONN-10). Reads and writes the raw value so entries such as %USERPROFILE%\bin stay
# unexpanded and the value stays REG_EXPAND_SZ. Folders compare case-insensitively, ignoring a trailing backslash.
param([string]$Add = '', [string]$Remove = '')

$folder = if ($Add -ne '') { $Add } else { $Remove }
if ($folder -eq '') { exit 0 }

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $entries = @($current -split ';' | Where-Object { $_ -ne '' })
  $others = @($entries | Where-Object { $_.TrimEnd('\') -ne $folder.TrimEnd('\') })
  $next = if ($Add -ne '') { $others + $folder } else { $others }
  if (($next -join ';') -ne ($entries -join ';')) {
    $key.SetValue('Path', ($next -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
  }
} finally {
  $key.Close()
}
