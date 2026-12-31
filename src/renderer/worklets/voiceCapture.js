// Audio thread: hands the microphone's samples to the page in 100 ms frames (lib/voiceCapture.ts)
class VoiceCapture extends AudioWorkletProcessor {
  frame = new Float32Array(sampleRate / 10)
  length = 0

  constructor() {
    super()
    // The end of the recording: what is left of the last frame, then a mark that nothing follows
    this.port.onmessage = () => {
      if (this.length) this.port.postMessage(this.frame.slice(0, this.length))
      this.length = 0
      this.port.postMessage(null)
    }
  }

  process([input]) {
    const samples = input[0]
    if (!samples) return true
    for (let offset = 0; offset < samples.length;) {
      const count = Math.min(samples.length - offset, this.frame.length - this.length)
      this.frame.set(samples.subarray(offset, offset + count), this.length)
      this.length += count
      offset += count
      if (this.length === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer])
        this.frame = new Float32Array(sampleRate / 10)
        this.length = 0
      }
    }
    return true
  }
}

registerProcessor('voice-capture', VoiceCapture)
