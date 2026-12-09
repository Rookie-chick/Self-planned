'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const script = String.raw`
$ErrorActionPreference = 'Stop'
$speaker = $null
$reader = $null
try {
    Add-Type -AssemblyName System.Speech
    $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
    $phrase = $reader.ReadToEnd()
    $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $available = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' })
    $voice = $available | Where-Object { $_.VoiceInfo.Culture.Name -eq 'en-US' } | Select-Object -First 1
    if (-not $voice) { $voice = $available | Select-Object -First 1 }
    if (-not $voice) { exit 2 }
    $speaker.SelectVoice($voice.VoiceInfo.Name)
    $speaker.Rate = -1
    $speaker.SetOutputToDefaultAudioDevice()
    $speaker.Speak($phrase)
} catch {
    exit 1
} finally {
    if ($speaker) { $speaker.Dispose() }
    if ($reader) { $reader.Dispose() }
}
`;

const encodedCommand = Buffer.from(script, 'utf16le').toString('base64');

function createNativeSpeaker() {
  let current;

  function stop() {
    if (!current) return;
    current.interrupted = true;
    current.child.kill();
    current = undefined;
  }

  function speak(text) {
    if (process.platform !== 'win32') throw new Error('本机 Windows 英文语音不可用。');
    if (typeof text !== 'string' || !text.trim() || text.length > 600) {
      throw new Error('无法播放这段内容，请选择一个英文单词或短语。');
    }
    stop();
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    });
    const playback = { child, interrupted: false };
    current = playback;

    return new Promise((resolve, reject) => {
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, 30000);
      const finish = (error) => {
        clearTimeout(timeout);
        if (current === playback) current = undefined;
        if (playback.interrupted || !error) resolve();
        else reject(error);
      };

      child.once('error', () => finish(new Error('Windows 英文语音无法启动。')));
      child.once('close', (code) => {
        if (timedOut) finish(new Error('播放发音超时。'));
        else if (code === 0) finish();
        else if (code === 2) finish(new Error('Windows 没有启用的英文语音。'));
        else finish(new Error('Windows 英文语音无法播放。'));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(text.trim(), 'utf8');
    });
  }

  return { speak, stop };
}

module.exports = { createNativeSpeaker };
