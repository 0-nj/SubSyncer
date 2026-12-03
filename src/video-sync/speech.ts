import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

/** Where voices start in 16 kHz mono audio, from Silero VAD (MIT, assets/vad) run by ONNX Runtime's WebAssembly build. */
export const SPEECH_RATE=16000;
const FRAME=512,CONTEXT=64,FRAME_SECONDS=FRAME/SPEECH_RATE;
/** A voice starts above ON and ends after END_SILENCE seconds below OFF; shorter bursts are not counted. */
const ON=.5,OFF=.35,END_SILENCE=.25,MIN_SPEECH=.2;
export interface SpeechSegment {start:number;end:number}

const modelPath=()=>process.env.VAD_MODEL_PATH||fileURLToPath(new URL('../../assets/vad/silero_vad.onnx',import.meta.url));
type Ort=typeof import('onnxruntime-web');
let loading:Promise<{ort:Ort;session:import('onnxruntime-web').InferenceSession}>|undefined;
/** One session for the process; loaded on first use, so servers without audio sync never load it. */
function model(){
 return loading??=(async()=>{
  const ort=await import('onnxruntime-web');
  ort.env.wasm.numThreads=1;
  ort.env.logLevel='error';
  const session=await ort.InferenceSession.create(await readFile(modelPath()));
  return {ort,session};
 })().catch(error=>{loading=undefined;throw error;});
}
// The session keeps one state at a time: runs are queued.
let queue:Promise<unknown>=Promise.resolve();
function exclusive<T>(task:()=>Promise<T>):Promise<T>{const run=queue.then(task,task);queue=run.catch(()=>{});return run;}

/** Speech probability for each 32 ms frame. */
export function speechProbabilities(pcm:Float32Array,signal?:AbortSignal):Promise<Float32Array>{
 return exclusive(async()=>{
  const {ort,session}=await model();
  let state=new ort.Tensor('float32',new Float32Array(2*128),[2,1,128]);
  const rate=new ort.Tensor('int64',BigInt64Array.from([BigInt(SPEECH_RATE)]),[]);
  const frames=Math.floor(pcm.length/FRAME),out=new Float32Array(frames),input=new Float32Array(CONTEXT+FRAME);
  for(let f=0;f<frames;f++){
   if(signal?.aborted)throw new Error('Speech detection stopped');
   // Each frame is preceded by the last 64 samples of the one before, as the model was trained.
   input.fill(0,0,CONTEXT);if(f>0)input.set(pcm.subarray(f*FRAME-CONTEXT,f*FRAME),0);
   input.set(pcm.subarray(f*FRAME,(f+1)*FRAME),CONTEXT);
   const result=await session.run({input:new ort.Tensor('float32',input.slice(),[1,CONTEXT+FRAME]),state,sr:rate});
   out[f]=(result.output!.data as Float32Array)[0]!;state=result.stateN as typeof state;
  }
  return out;
 });
}
/** Speech stretches from frame probabilities, in seconds from the start of the audio. */
export function speechSegments(probabilities:ArrayLike<number>):SpeechSegment[]{
 const segments:SpeechSegment[]=[];let start=-1,quiet=0;
 for(let f=0;f<probabilities.length;f++){
  const p=probabilities[f]!,t=f*FRAME_SECONDS;
  if(start<0){if(p>=ON){start=t;quiet=0;}continue;}
  if(p<OFF){quiet+=FRAME_SECONDS;if(quiet>=END_SILENCE){segments.push({start,end:t+FRAME_SECONDS-quiet});start=-1;}}
  else quiet=0;
 }
 if(start>=0)segments.push({start,end:probabilities.length*FRAME_SECONDS});
 return segments.filter(s=>s.end-s.start>=MIN_SPEECH);
}
export async function detectSpeech(pcm:Float32Array,signal?:AbortSignal):Promise<SpeechSegment[]>{
 return speechSegments(await speechProbabilities(pcm,signal));
}
/** Signed 16-bit little-endian PCM (ffmpeg's s16le) as floats. */
export function pcmFromS16(bytes:Buffer):Float32Array{
 const out=new Float32Array(bytes.length>>1);for(let i=0;i<out.length;i++)out[i]=bytes.readInt16LE(i*2)/32768;return out;
}
