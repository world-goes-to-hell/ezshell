'use strict'

const path = require('node:path')
const { spawn } = require('node:child_process')

const MAX_PIXELS = 32 * 1024 * 1024
const MAX_PACKET = 64 * 1024 * 1024
const CAPTURE_TIMEOUT_MS = 750
const STARTUP_TIMEOUT_MS = 5000
const RETRY_MS = 30_000

// A private pipe carries bounds and lossless PNGs. The helper takes no screenshots until it receives bounds.
const worker = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public static class EzShellScreens {
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr target, int x, int y, int w, int h, IntPtr source, int sx, int sy, uint rasterOp);
    const uint SourceCopyWithLayeredWindows = 0x40CC0020;

    static byte[] Capture(int[] rect) {
        IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // per-monitor aware v2
        if (previous == IntPtr.Zero) throw new InvalidOperationException();
        try {
            using (var image = new Bitmap(rect[2], rect[3], PixelFormat.Format32bppRgb))
            using (var graphics = Graphics.FromImage(image)) {
                IntPtr source = GetDC(IntPtr.Zero);
                if (source == IntPtr.Zero) throw new InvalidOperationException();
                try {
                    IntPtr target = graphics.GetHdc();
                    try {
                        if (!BitBlt(target, 0, 0, rect[2], rect[3], source, rect[0], rect[1], SourceCopyWithLayeredWindows))
                            throw new InvalidOperationException();
                    } finally { graphics.ReleaseHdc(target); }
                } finally { ReleaseDC(IntPtr.Zero, source); }
                using (var png = new MemoryStream()) {
                    image.Save(png, ImageFormat.Png);
                    return png.ToArray();
                }
            }
        } finally { SetThreadDpiAwarenessContext(previous); }
    }

    public static void Run() {
        using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
            output.Write(0); // ready
            output.Flush();
            for (string line; (line = Console.ReadLine()) != null;) {
                byte[][] images;
                try {
                    var rects = Array.ConvertAll(line.Split(';'), rect => Array.ConvertAll(rect.Split(','), int.Parse));
                    images = new byte[rects.Length][];
                    Parallel.For(0, rects.Length, i => { images[i] = Capture(rects[i]); });
                } catch {
                    output.Write(0); // capture unavailable
                    output.Flush();
                    continue;
                }
                int length = 0;
                foreach (byte[] png in images) length += sizeof(int) + png.Length;
                output.Write(length);
                foreach (byte[] png in images) {
                    output.Write(png.Length);
                    output.Write(png);
                }
                output.Flush();
            }
        }
    }
}
'@
[EzShellScreens]::Run()
`
const encodedWorker = Buffer.from(worker, 'utf16le').toString('base64')

function validBounds(rects) {
  let pixels = 0
  for (const { x, y, width, height } of rects) {
    if (![x, y, width, height].every(value => Number.isInteger(value) && Math.abs(value) <= 32768) || width < 1 || height < 1) return false
    pixels += width * height
  }
  return rects.length > 0 && rects.length <= 24 && pixels <= MAX_PIXELS
}

function pngFrames(packet, rects) {
  let offset = 0
  const frames = []
  for (const { width, height } of rects) {
    if (packet.length - offset < 4) return null
    const length = packet.readUInt32LE(offset)
    offset += 4
    if (length < 24 || length > packet.length - offset) return null
    const png = packet.subarray(offset, offset + length)
    if (png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || png.toString('ascii', 12, 16) !== 'IHDR' ||
        png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) return null
    frames.push(png)
    offset += length
  }
  return offset === packet.length ? frames : null
}

function createWindowsCapture({ spawnProcess = spawn, env = process.env } = {}) {
  let helper = null
  let retryAfter = 0

  function finish(state, frames) {
    const pending = state.pending
    if (!pending) return
    state.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.cancel)
    pending.resolve(frames)
  }

  function stop(retry = false) {
    const state = helper
    if (!state) return
    helper = null
    if (retry) retryAfter = Date.now() + RETRY_MS
    clearTimeout(state.startup)
    finish(state, null)
    state.child.stdin.destroy()
    state.child.kill()
  }

  function warm() {
    if (helper || Date.now() < retryAfter) return
    const exe = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    let child
    try {
      child = spawnProcess(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedWorker], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
      })
    } catch {
      retryAfter = Date.now() + RETRY_MS
      return
    }
    const state = { child, ready: false, length: null, pending: null, startup: null }
    helper = state
    const broken = () => { if (helper === state) stop(true) }
    state.startup = setTimeout(broken, STARTUP_TIMEOUT_MS)
    state.startup.unref?.()
    child.on('error', broken)
    child.once('exit', broken)
    child.stdin.on('error', broken)
    child.stdout.on('error', broken)
    child.stdout.on('readable', () => {
      if (helper !== state) return
      if (state.length === null) {
        const header = child.stdout.read(4)
        if (!header) return
        state.length = header.readUInt32LE(0)
      }
      if (!state.ready) {
        if (state.length !== 0) return broken()
        state.ready = true
        state.length = null
        clearTimeout(state.startup)
        return
      }
      if (!state.pending || state.length > MAX_PACKET) return broken()
      if (!state.length) {
        state.length = null
        return finish(state, null)
      }
      const packet = child.stdout.read(state.length)
      if (!packet) return
      state.length = null
      const frames = pngFrames(packet, state.pending.rects)
      if (!frames) return broken()
      finish(state, frames)
    })
  }

  function capture(rects, signal) {
    if (signal?.aborted || !validBounds(rects)) return Promise.resolve(null)
    warm()
    const state = helper
    // While starting or recovering, let the caller use its normal capture immediately.
    if (!state?.ready || state.pending) return Promise.resolve(null)
    return new Promise(resolve => {
      const cancel = () => { if (helper === state) stop() }
      const timer = setTimeout(() => { if (helper === state) stop(true) }, CAPTURE_TIMEOUT_MS)
      timer.unref?.()
      state.pending = { resolve, timer, cancel, signal, rects }
      signal?.addEventListener('abort', cancel, { once: true })
      state.child.stdin.write(rects.map(({ x, y, width, height }) => [x, y, width, height].join(',')).join(';') + '\n')
    })
  }

  return { warm, capture, stop }
}

module.exports = { createWindowsCapture, pngFrames }
