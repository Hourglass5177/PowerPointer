param([Parameter(Mandatory=$true)][string]$InputFile, [Parameter(Mandatory=$true)][string]$OutputFile, [string]$CancelFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$word = $null
$document = $null
$priorLinks = $null
function Assert-Active { if ($CancelFile -and (Test-Path -LiteralPath $CancelFile)) { throw 'CANCELLED' } }
try {
    Assert-Active
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $priorLinks = $word.Options.UpdateLinksAtOpen
    $word.Options.UpdateLinksAtOpen = $false
    # A private Word instance; read-only, no recent-file entry, no password dialog.
    $document = $word.Documents.Open($InputFile, $false, $true, $false, '', '', $false, '', '', 0, 0, $false)
    Assert-Active
    $document.ExportAsFixedFormat($OutputFile, 17)
    Assert-Active
    [Console]::WriteLine('{}')
} catch {
    [Console]::Error.WriteLine(('Word: {0}' -f $_.Exception.Message))
    exit 1
} finally {
    if ($document) { try { $document.Close(0) } catch {}; [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document) }
    if ($word) { try { if ($null -ne $priorLinks) { $word.Options.UpdateLinksAtOpen = $priorLinks }; $word.Quit(0) } catch {}; [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word) }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
