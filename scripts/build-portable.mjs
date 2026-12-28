import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distSrcDir = path.join(rootDir, 'dist');
const outDir = path.join(rootDir, 'release', 'PdfCompare-Portable');
const distDstDir = path.join(outDir, 'dist');

if (!fs.existsSync(distSrcDir) || !fs.existsSync(path.join(distSrcDir, 'index.html'))) {
  console.error('[build-portable] 找不到 dist/index.html，請先執行 npm run build');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.cpSync(distSrcDir, distDstDir, { recursive: true });

// Pure ASCII launcher so it works cleanly regardless of Windows codepage
// and handles spaces or CJK characters in the parent directory path.
const batContent = [
  '@echo off',
  'setlocal',
  'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"',
  'if errorlevel 1 pause',
  '',
].join('\r\n');

const psContent = `param(
    [switch]$NoBrowser,
    [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$distDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'dist'))
$distPrefix = $distDir.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar

if (-not (Test-Path -LiteralPath (Join-Path $distDir 'index.html') -PathType Leaf)) {
    Write-Host '錯誤：找不到 dist\\index.html，請確認整個資料夾已完整複製。' -ForegroundColor Red
    exit 1
}

if ($Port -le 0) {
    $tcp = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $Port = $tcp.LocalEndpoint.Port
    $tcp.Stop()
}

$url = "http://localhost:$Port/"
$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add($url)
$listener.Start()

$mimeMap = @{
    '.html'  = 'text/html; charset=utf-8'
    '.htm'   = 'text/html; charset=utf-8'
    '.js'    = 'application/javascript; charset=utf-8'
    '.mjs'   = 'application/javascript; charset=utf-8'
    '.css'   = 'text/css; charset=utf-8'
    '.wasm'  = 'application/wasm'
    '.json'  = 'application/json; charset=utf-8'
    '.png'   = 'image/png'
    '.jpg'   = 'image/jpeg'
    '.jpeg'  = 'image/jpeg'
    '.svg'   = 'image/svg+xml'
    '.ico'   = 'image/x-icon'
    '.woff2' = 'font/woff2'
}

Write-Host ''
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host "  PDF 視覺比對工具已啟動：$url" -ForegroundColor Green
Write-Host '  所有 PDF 皆在本機瀏覽器運算，檔案不會上傳至任何伺服器'
Write-Host '  關閉此黑色視窗即可停止服務'
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host ''

if (-not $NoBrowser) {
    Start-Process $url
}

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        try {
            $req = $ctx.Request
            $res = $ctx.Response

            if ($req.HttpMethod -ne 'GET' -and $req.HttpMethod -ne 'HEAD') {
                $res.StatusCode = 405
                $res.Close()
                continue
            }

            $rawPath = [System.Uri]::UnescapeDataString($req.Url.AbsolutePath)
            if ($rawPath -eq '/' -or [string]::IsNullOrEmpty($rawPath)) {
                $relPath = 'index.html'
            } else {
                $relPath = $rawPath.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            }

            $targetPath = [System.IO.Path]::GetFullPath((Join-Path $distDir $relPath))

            if (-not $targetPath.StartsWith($distPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                $res.StatusCode = 404
                $res.Close()
                continue
            }

            if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
                $res.StatusCode = 404
                $res.Close()
                continue
            }

            $ext = [System.IO.Path]::GetExtension($targetPath).ToLowerInvariant()
            if ($mimeMap.ContainsKey($ext)) {
                $res.ContentType = $mimeMap[$ext]
            } else {
                $res.ContentType = 'application/octet-stream'
            }

            if ($ext -eq '.html' -or $ext -eq '.htm') {
                $res.Headers['Cache-Control'] = 'no-cache'
            } else {
                $res.Headers['Cache-Control'] = 'public, max-age=3600'
            }

            $fileInfo = [System.IO.FileInfo]::new($targetPath)
            $res.ContentLength64 = $fileInfo.Length
            $res.StatusCode = 200

            if ($req.HttpMethod -eq 'GET') {
                $fs = [System.IO.File]::OpenRead($targetPath)
                try {
                    $fs.CopyTo($res.OutputStream)
                } finally {
                    $fs.Close()
                }
            }

            $res.OutputStream.Close()
            $res.Close()
        } catch {
            # Ignore client disconnect / aborted transfer errors so server stays alive
            try { $ctx.Response.Abort() } catch {}
        }
    }
} finally {
    if ($listener.IsListening) {
        $listener.Stop()
    }
    $listener.Close()
}
`.replace(/\n/g, '\r\n');

const readmeContent = [
  'PDF 視覺比對工具（免安裝可攜版）',
  '==================================',
  '',
  '使用方式：',
  '1. 請先將整個資料夾完整複製到本機磁碟（不要直接在壓縮檔內執行）。',
  '2. 雙擊「啟動PDF比對.bat」。',
  '3. 瀏覽器會自動開啟本機網址（http://localhost:連接埠/），上傳左右兩份 PDF 即可開始比對。',
  '4. 使用完畢後，直接關閉黑色視窗即可停止服務。',
  '',
  '系統需求與說明：',
  '- Windows 10 / 11（內建 PowerShell，無須安裝 Node.js、Python 或其他執行環境）。',
  '- 建議使用最新版 Microsoft Edge、Google Chrome 或 Firefox。',
  '- 所有 PDF 渲染與影像比對皆在本機瀏覽器內完成，檔案不會上傳至外部網路。',
  '- 請勿單獨雙擊 dist\\index.html，瀏覽器安全性限制會阻擋 WASM 與 Web Worker。',
  '',
].join('\r\n');

const UTF8_BOM = '\uFEFF';
fs.writeFileSync(path.join(outDir, '啟動PDF比對.bat'), batContent, { encoding: 'ascii' });
fs.writeFileSync(path.join(outDir, 'server.ps1'), UTF8_BOM + psContent, { encoding: 'utf8' });
fs.writeFileSync(path.join(outDir, '使用說明.txt'), UTF8_BOM + readmeContent, { encoding: 'utf8' });

console.log(`[build-portable] 已產生免安裝可攜版：${outDir}`);
