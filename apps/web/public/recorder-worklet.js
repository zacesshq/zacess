// Turns the microphone's sound into whole chunks of 16-bit mono audio on the audio thread, so a busy
// page never leaves a hole in a recording. It is plain JavaScript because a worklet is not bundled.
class Recorder extends AudioWorkletProcessor {
  constructor({ processorOptions: { rate, chunkSeconds } }) {
    super();
    this.step = sampleRate / rate;
    this.chunk = new Int16Array(Math.round(rate * chunkSeconds));
    this.filled = 0;
    // the average of the input samples that fall within one output sample
    this.sum = 0;
    this.weight = 0;
    this.peak = 0;
    this.quanta = 0;
    this.paused = false;
    this.port.onmessage = ({ data }) => {
      if (data !== "resume") this.flush();
      this.paused = data !== "resume";
      this.port.postMessage({ done: data });
    };
  }

  flush() {
    if (!this.filled) return;
    const data = this.chunk.slice(0, this.filled).buffer;
    this.filled = 0;
    this.port.postMessage({ data }, [data]);
  }

  push(sample) {
    const value = Math.max(-1, Math.min(1, sample));
    this.peak = Math.max(this.peak, Math.abs(value));
    this.chunk[this.filled++] = Math.round(value * 32767);
    if (this.filled === this.chunk.length) this.flush();
  }

  process([input]) {
    const frames = input[0]?.length ?? 0;
    if (this.paused || !frames) return true;
    for (let i = 0; i < frames; i++) {
      let mono = 0;
      for (const channel of input) mono += channel[i] / input.length;
      let left = 1;
      while (this.weight + left >= this.step) {
        const part = this.step - this.weight;
        this.push((this.sum + mono * part) / this.step);
        left -= part;
        this.sum = 0;
        this.weight = 0;
      }
      this.sum += mono * left;
      this.weight += left;
    }
    if (++this.quanta % 128 === 0) {
      this.port.postMessage({ peak: this.peak, filled: this.filled });
      this.peak = 0;
    }
    return true;
  }
}

registerProcessor("zacess-recorder", Recorder);
