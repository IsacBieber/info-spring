# Windows x64, .NET Framework 4.8, WebView2 Runtime. Only the desktop wrapper is built here.
[CmdletBinding()]
param(
    [switch] $Test,
    [string] $InstallRoot,
    [string] $TestSpring,
    [string] $SdkPackage
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$branch = git -C $repo branch --show-current
if ($LASTEXITCODE -ne 0 -or $branch -ne 'main') { throw 'Build Info Spring on main only.' }
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 required.' }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $repo 'dist\desktop'
$cache = Join-Path $repo 'dist\webview2-sdk'
$version = '1.0.4370.26'
$sha = '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
New-Item -ItemType Directory -Force -Path $cache,$out | Out-Null
if (!$SdkPackage) {
    $SdkPackage = Join-Path $cache "$version.zip"
    if (!(Test-Path -LiteralPath $SdkPackage)) {
        $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
        Invoke-WebRequest $url -OutFile $SdkPackage -UseBasicParsing
    }
}
if ((Get-FileHash -LiteralPath $SdkPackage -Algorithm SHA256).Hash -ne $sha) { throw 'Unexpected WebView2 SDK hash.' }
$pkg = Join-Path $cache $version
Expand-Archive -LiteralPath $SdkPackage -DestinationPath $pkg -Force
$libs = @(
    "$pkg\lib\net462\Microsoft.Web.WebView2.Core.dll",
    "$pkg\lib\net462\Microsoft.Web.WebView2.WinForms.dll",
    "$pkg\runtimes\win-x64\native\WebView2Loader.dll"
)
Copy-Item -LiteralPath $libs -Destination $out
Copy-Item -LiteralPath "$pkg\LICENSE.txt" -Destination "$out\WebView2-LICENSE.txt"
Copy-Item -LiteralPath "$pkg\NOTICE.txt" -Destination "$out\WebView2-NOTICE.txt"
Copy-Item -LiteralPath "$PSScriptRoot\InfoSpring.ico" -Destination $out

# Embed the local client only. All API calls stay on the original loopback origin.
$web = Join-Path $repo 'frontend\dist'
if (!(Test-Path -LiteralPath "$web\index.html")) { throw 'Run npm run build in frontend first.' }
$resources = @("/resource:$web\index.html,web.index.html")
foreach ($asset in Get-ChildItem -LiteralPath "$web\assets" -File) {
    $resources += "/resource:$($asset.FullName),web.assets/$($asset.Name)"
}
$sources = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | Select-Object -ExpandProperty FullName)
$options = @('/nologo','/target:winexe','/optimize+','/platform:x64','/warnaserror','/codepage:65001',
    '/reference:System.Windows.Forms.dll,System.Web.Extensions.dll,System.Management.dll,System.Drawing.dll',
    "/reference:$($libs[0])","/reference:$($libs[1])","/win32icon:$out\InfoSpring.ico")
& $csc @options @resources "/out:$out\InfoSpring.exe" @sources
if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }
Write-Host "Built $out\InfoSpring.exe"

if ($InstallRoot) {
    $InstallRoot = (Resolve-Path -LiteralPath $InstallRoot).Path
    $installedSpring = Join-Path $InstallRoot 'bin\spring.exe'
    if (!(Test-Path -LiteralPath $installedSpring -PathType Leaf)) { throw "Missing $installedSpring" }
    if (!$TestSpring) { $TestSpring = $installedSpring }
}
if ($Test) {
    if (!$TestSpring) { $TestSpring = Join-Path $repo 'dist\spring.exe' }
    $TestSpring = (Resolve-Path -LiteralPath $TestSpring).Path
    & $csc @options @resources "/out:$out\Smoke.exe" /main:Smoke @sources "$PSScriptRoot\tests\Smoke.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Desktop test build failed.' }
    $log = Join-Path $out 'smoke.log'
    $testProcess = Start-Process -FilePath "$out\Smoke.exe" -WindowStyle Hidden -PassThru -ArgumentList ('"'+$TestSpring+'" "'+$log+'"')
    if (!$testProcess.WaitForExit(65000)) { throw "Desktop test timed out. See $log" }
    Get-Content -LiteralPath $log -Encoding utf8
    if ($testProcess.ExitCode -ne 0) { throw "Desktop test failed. See $log" }
}
if (!$InstallRoot) { return }

# Update the desktop files only. Leave the installed spring.exe and running MCP sessions alone.
$dest = Join-Path $InstallRoot 'desktop'
$exe = Join-Path $dest 'InfoSpring.exe'
if (Get-Process -Name InfoSpring -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
    throw 'Exit the Info Spring tray app before updating the desktop files.'
}
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$linkPath = Join-Path $desktop 'Info Spring.lnk'
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
if ((Test-Path -LiteralPath $linkPath) -and $link.TargetPath -ne $exe) { throw "Different shortcut exists: $linkPath" }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$files = @('InfoSpring.ico','WebView2-LICENSE.txt','WebView2-NOTICE.txt') +
    @($libs | ForEach-Object { [IO.Path]::GetFileName($_) }) + @('InfoSpring.exe')
foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $out $name) -Destination $dest }
$link.TargetPath = $exe
$link.WorkingDirectory = $dest
$link.Arguments = ''
$link.IconLocation = "$exe,0"
$link.Description = 'Info Spring'
$link.WindowStyle = 1
$link.Save()
Write-Host "Installed $linkPath"
