"use client";
/**
 * Edge agent on a Windows PC (for example the computer that runs SmartPSS or iVMS), without Docker.
 * The agent runs as a scheduled task under SYSTEM at start-up, restarting itself if it stops.
 * Not yet tried on a real Windows PC: docs/cameras-and-video.md says so too.
 */
import { CopyBlock } from "./CopyBlock";

/** Without the first line, Windows stops a scheduled task after 3 days, and does not start it on battery. The rest keeps the PC awake, also with the lid closed. */
export const keepRunning = [
  'Set-ScheduledTask -TaskName "Lensmon Edge" -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable)',
  "powercfg /change standby-timeout-ac 0",
  "powercfg /change hibernate-timeout-ac 0",
  "powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0",
  "powercfg /setactive SCHEME_CURRENT",
];

/** Newest agent over the old one. run-edge.cmd starts it again within 10 seconds; the camera list and login stay. */
export const updateAgent = [
  '$ErrorActionPreference = "Stop"',
  'Invoke-WebRequest https://app.lensmonai.com/downloads/lensmon-edge.mjs -OutFile C:\\LensmonEdge\\lensmon-edge.new -UseBasicParsing',
  'Move-Item -Force C:\\LensmonEdge\\lensmon-edge.new C:\\LensmonEdge\\lensmon-edge.mjs',
  `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq "node.exe" -and $_.CommandLine -like "*lensmon-edge.mjs*") -or $_.ExecutablePath -eq "C:\\ffmpeg\\bin\\ffmpeg.exe" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
].join("\n");

export function WindowsSteps({ apiUrl, code }: { apiUrl: string; code: string }) {
  const enrol = [
    "cd C:\\LensmonEdge",
    '$env:LENSMON_DATA_DIR = "C:\\LensmonEdge\\data"',
    `node .\\lensmon-edge.mjs enroll --api ${apiUrl} --code ${code}`,
    'icacls C:\\LensmonEdge\\data /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"',
  ].join("\n");
  // `timeout` fails without a console (scheduled task), so ping provides the 10 s pause before a restart.
  const runCmd = [
    "@echo off",
    "set LENSMON_DATA_DIR=C:\\LensmonEdge\\data",
    "set FFMPEG_PATH=C:\\ffmpeg\\bin\\ffmpeg.exe",
    ":loop",
    '"C:\\Program Files\\nodejs\\node.exe" C:\\LensmonEdge\\lensmon-edge.mjs run >> C:\\LensmonEdge\\data\\edge.log 2>&1',
    "ping -n 11 127.0.0.1 >nul",
    "goto loop",
  ].join("\r\n");
  const task = [
    'schtasks /Create /TN "Lensmon Edge" /SC ONSTART /RU SYSTEM /RL HIGHEST /TR "C:\\LensmonEdge\\run-edge.cmd"',
    ...keepRunning,
    'schtasks /Run /TN "Lensmon Edge"',
  ].join("\n");
  return (
    <ol className="list-decimal space-y-4 pl-5">
      <li>
        <p className="font-medium text-strong">Install Node.js and ffmpeg</p>
        <p className="mt-1 text-xs text-ink-300">Node.js 22 LTS from nodejs.org (default options). ffmpeg for Windows from ffmpeg.org (Download → Windows builds),
          unzipped so that <code className="text-ink-200">C:\ffmpeg\bin\ffmpeg.exe</code> exists.</p>
      </li>
      <li>
        <p className="font-medium text-strong">Download the agent</p>
        <p className="mt-1 text-xs text-ink-300">Create the folder <code className="text-ink-200">C:\LensmonEdge</code> and save{" "}
          <a className="text-accent-300 underline hover:text-strong" href="/downloads/lensmon-edge.mjs" download>lensmon-edge.mjs</a> into it.</p>
      </li>
      <li>
        <p className="mb-2 font-medium text-strong">Enrol: open PowerShell as Administrator and run</p>
        <CopyBlock label="PowerShell enrolment commands" text={enrol} />
        <p className="mt-1 text-xs text-ink-400">The last line lets only Windows itself and administrators read the device key.</p>
      </li>
      <li>
        <p className="mb-2 font-medium text-strong">Save this as <code className="text-ink-200">C:\LensmonEdge\run-edge.cmd</code></p>
        <CopyBlock label="run-edge.cmd" text={runCmd} />
      </li>
      <li>
        <p className="mb-2 font-medium text-strong">Start it now and at every start-up (PowerShell as Administrator)</p>
        <CopyBlock label="Scheduled task commands" text={task} />
      </li>
      <li>
        <p className="font-medium text-strong">Keep the PC awake</p>
        <p className="mt-1 text-xs text-ink-300">Step 5 already turned sleep off while the PC is plugged in. Keep it plugged in, and keep the lid of a laptop free for cooling. A UPS is recommended. If something goes wrong, the log is in{" "}
          <code className="text-ink-200">C:\LensmonEdge\data\edge.log</code>.</p>
      </li>
      <li className="list-none text-xs text-ink-400">These Windows steps have not been tried on a real PC yet. If a step fails, contact support with the message shown.</li>
    </ol>
  );
}
