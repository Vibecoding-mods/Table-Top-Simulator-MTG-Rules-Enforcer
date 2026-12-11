# Full hosting, end of game night: stop the Windows TTS host and delete the Forge droplet, then check both.
#   powershell -File tools\night-down.ps1 -InstanceId i-xxxxxxxx [-AwsProfile ttsnight]
param(
    [Parameter(Mandatory = $true)][string]$InstanceId,
    [string]$AwsProfile = "ttsnight"
)
$ErrorActionPreference = "Stop"

# (under Stop a failing native command is not an error in Windows PowerShell 5.1: every aws call is checked by hand,
# and the "stopped" line is printed only when the instance itself says so)
aws ec2 stop-instances --instance-ids $InstanceId --profile $AwsProfile | Out-Null
$stopFailed = $LASTEXITCODE
& "$PSScriptRoot\vps-down.ps1" # (still run when the stop failed: the droplet bills hourly too)
if ($stopFailed -ne 0) { throw "aws could not stop $InstanceId (exit $stopFailed): it may still be running and billing hourly. Stop it in the AWS console." }
aws ec2 wait instance-stopped --instance-ids $InstanceId --profile $AwsProfile
if ($LASTEXITCODE -ne 0) { throw "$InstanceId did not reach 'stopped' (aws exit $LASTEXITCODE): it may still be running and billing hourly." }
$state = (aws ec2 describe-instances --instance-ids $InstanceId --profile $AwsProfile --query "Reservations[0].Instances[0].State.Name" --output text)
if ($LASTEXITCODE -ne 0 -or "$state".Trim() -ne "stopped") { throw "$InstanceId is '$state', not stopped: it may still be billing hourly. Stop it in the AWS console." }
Write-Host "Windows host stopped. Its disk still bills a little each month; compute doesn't."
