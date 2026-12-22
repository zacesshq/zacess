import * as ort from "./ort.wasm.min.mjs";

async function load(assets) {
  async function verify(array, expected) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", array));
    if (Array.from(digest, n => n.toString(16).padStart(2,"0")).join("") !== expected) {
      self.postMessage({corrupt:true});
      throw Error();
    }
  }
  const join = parts => {
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      bytes.set(new Uint8Array(part), offset);
      offset += part.byteLength;
    }
    return bytes;
  };
  const encoder = join(assets.slice(0,4));
  const decoder = join(assets.slice(4,6));
  const wasm = new Uint8Array(assets[6]);
  const vocab = new Uint8Array(assets[7]);
  const expected = __DIGESTS__;
  for (const [i, bytes] of [encoder, decoder, wasm, vocab].entries()) await verify(bytes, expected[i]);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: new URL("ort-wasm-simd-threaded.mjs",import.meta.url).href };
  const enc = await ort.InferenceSession.create(encoder);
  const dec = await ort.InferenceSession.create(decoder);
  return { enc, dec, vocab: JSON.parse(new TextDecoder().decode(vocab)) };
}

// match the model's bicubic filter, including its wider support when shrinking a picture
function weights(length) {
  const scale = length / 384;
  const width = Math.max(1,scale);
  return Array.from({length:384}, (_,i) => {
    const centre = (i+0.5)*scale;
    const samples = [];
    let total = 0;
    for(let j=Math.max(0,Math.floor(centre-2*width+0.5));j<Math.min(length,Math.floor(centre+2*width+0.5));j++) {
      const x = Math.abs((j+0.5-centre)/width);
      const w = x < 1 ? (1.5*x-2.5)*x*x+1 : ((-0.5*x+2.5)*x-4)*x+2;
      samples.push([j,w]);
      total += w;
    }
    return samples.map(([j,w]) => [j,Math.round(w / total * 4194304)]);
  });
}

function input({data,width,height}) {
  const xs = weights(width), ys = weights(height);
  const tmp = new Uint8ClampedArray(384*height);
  const out = new Float32Array(3*384*384);
  for(let c=0;c<3;c++) {
    for(let y=0;y<height;y++) for(let x=0;x<384;x++) {
      let sum = 2097152;
      for(const [i,w] of xs[x]) sum += w * data[(y*width+i)*4+c];
      tmp[y*384+x] = Math.floor(sum / 4194304);
    }
    for(let y=0;y<384;y++) for(let x=0;x<384;x++) {
      let sum = 2097152;
      for(const [i,w] of ys[y]) sum += w * tmp[i*384+x];
      out[c*384*384+y*384+x] = Math.fround(Math.min(255,Math.max(0,Math.floor(sum/4194304))) / 255)*2-1;
    }
  }
  return new ort.Tensor("float32",out,[1,3,384,384]);
}

let model;
self.onmessage = async ({data}) => {
  try {
    const start = performance.now();
    model ??= await load(data.assets);
    const { enc, dec, vocab } = model;
    const ready = performance.now();
    const tensor = input(data.pixels);
    const states = (await enc.run({[enc.inputNames[0]]:tensor}))[enc.outputNames[0]];
    const ids = [1];
    while (ids.length < 200) {
      const step = new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)),[1,ids.length]);
      const output = await dec.run({input_ids:step,encoder_hidden_states:states});
      const result = output[dec.outputNames[0]];
      const logits = result.data.subarray((ids.length-1)*result.dims[2]);
      let best = 0;
      for(let i=1;i<logits.length;i++) if(logits[i]>logits[best]) best=i;
      for(const tensor of Object.values(output)) tensor.dispose();
      step.dispose();
      if(best===2) break;
      ids.push(best);
    }
    states.dispose();
    tensor.dispose();
    const source = new TextDecoder().decode(Uint8Array.from(ids.slice(1).flatMap(i=>vocab[i] ?? [])));
    self.postMessage({source, load:data.wait+ready-start, elapsed:performance.now()-ready, truncated:ids.length===200});
  } catch {
    self.postMessage({error:true});
  }
};
