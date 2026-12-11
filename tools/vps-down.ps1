# Delete tonight's Forge droplet. The golden snapshot stays. A powered-off droplet still bills, so this has to delete it.
param([string]$Name = "manabrew-vps")
$ErrorActionPreference = "Stop"

# (a failed doctl -- not signed in, token expired, offline -- lists nothing, and under Stop a native command's non-zero
# exit is not an error in Windows PowerShell 5.1, so without this check the script said "No droplet left" while it billed)
function Get-Droplet {
    $names = doctl compute droplet list --format Name --no-header
    if ($LASTEXITCODE -ne 0) { throw "Could not list droplets (doctl exit $LASTEXITCODE): check doctl auth. The $Name droplet may still be billing." }
    $names | Where-Object { $_.Trim() -eq $Name }
}

$existing = Get-Droplet
if ($existing) {
    doctl compute droplet delete $Name --force
    if ($LASTEXITCODE -ne 0) { throw "doctl could not delete $Name (exit $LASTEXITCODE): it is still billing; delete it in the DigitalOcean dashboard." }
}

$left = Get-Droplet
if ($left) { throw "$Name is still there and still billing: delete it in the DigitalOcean dashboard." }
Write-Host "No $Name droplet left."
