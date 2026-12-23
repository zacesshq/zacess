import {loadAssets,removeAssets,type Download} from "@/lib/photoAssets";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Document } from "@/core";
import { decimal, percent, t, type MessageKey } from "@/i18n";
import { pictureSource } from "@/lib/photoEquation";
import { image, pictures, type Picture } from "@/lib/pictures";
import { Equations } from "./Equations";
import { ErrorMessage } from "./ErrorMessage";
import { Button } from "./ui/button";

type Box = { x:number; y:number; width:number; height:number };
type Result = { source:string; load:number; elapsed:number; truncated:boolean };
interface Props {
  doc: Document;
  file?: File;
  accept: (next:Document) => void;
  say?: (words:string) => void;
}
const fields = { x:"photoMathX", y:"photoMathY", width:"photoMathWidth", height:"photoMathHeight" } as const;
const control = { minHeight:44, minWidth:44, maxWidth:"100%", border:"2px solid currentColor" };

/** What the download has reached, said in steps of a tenth or ten megabytes so a screen reader is not flooded. */
function downloading({received,total}: Download, spoken: boolean) {
  if (total) {
    const share = Math.min(1, received / total);
    return t("photoMathDownloading", { percent: percent(spoken ? Math.floor(share * 10) / 10 : Math.floor(share * 100) / 100) });
  }
  const megabytes = received / 1e6;
  return t("photoMathDownloadingSize", { size: spoken ? decimal(10 * Math.floor(megabytes / 10), 0) : decimal(Math.floor(megabytes), 0) });
}

export default function Photo({doc,file,accept,say}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const worker = useRef<Worker | null>(null);
  const controller = useRef<AbortController | null>(null);
  const start = useRef<number[] | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  // the focus moves to the reading once it arrives, so it is heard and the next step is in reach
  const arrived = useRef(false);
  const [list,setList] = useState<Picture[]>([]);
  const [picture,setPicture] = useState<Picture>();
  const [box,setBox] = useState<Box>();
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState<MessageKey>();
  // the first reading fetches about 134 MB. The reader is shown how far it has gone instead of a still message
  const [download,setDownload] = useState<Download>();
  const [answer,setAnswer] = useState<Result>();
  // a reading that cannot be used is said by the status when it arrives, so the warning below waits for an edit
  const [edited,setEdited] = useState(false);
  const [preview,setPreview] = useState<HTMLDivElement | null>(null);
  // the preview belongs to the accepted block and must disappear when the block goes
  const previews = useRef(new WeakMap<object, {url:string; marked:string}>());
  const accepted = doc.blocks.flatMap((block) => previews.current.get(block as object) ?? []);
  const input = useRef<HTMLInputElement>(null);
  const [lastPhoto, setLastPhoto] = useState<Picture>();
  const parsed = answer && !answer.truncated ? pictureSource(answer.source) : null;
  const pages = doc.pages.length;

  useEffect(() => () => { controller.current?.abort(); worker.current?.terminate(); }, []);
  useEffect(() => {
    let current = true;
    if (file) pictures(file,pages,doc.source.format).then(items => {
      if (current) setList(items);
    }).catch(() => current && setStatus("photoMathFailed"));
    return () => { current = false; };
  }, [file,pages,doc.source.format]);

  useEffect(() => {
    if (!answer || !arrived.current) return;
    arrived.current = false;
    result.current?.focus();
  }, [answer]);

  useEffect(() => {
    if (!picture) return;
    let current = true;
    const buffer = document.createElement("canvas");
    setStatus("photoMathOpening");
    setBox(undefined);
    picture.draw(buffer).then(() => {
      if (!current) return;
      const el = canvas.current!;
      const {width,height} = buffer;
      el.width = width;
      el.height = height;
      el.getContext("2d")!.drawImage(buffer,0,0);
      setBox({x:0,y:0,width,height});
      setStatus(undefined);
    }).catch(() => current && setStatus("photoMathFailed"));
    return () => { current = false; };
  },[picture]);

  function cancel(message: MessageKey) {
    controller.current?.abort();
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
    setDownload(undefined);
    setStatus(message);
  }

  function select(next:Picture) {
    // invalidate the old crop synchronously before the next image starts decoding
    setBox(undefined);
    setLastPhoto(undefined);
    setPicture(next);
  }

  async function read() {
    if (!box || busy) return;
    const pixels = canvas.current!.getContext("2d")!.getImageData(box.x,box.y,box.width,box.height);
    setBusy(true);
    setStatus("photoMathBusy");
    try {
      const url = new URL("/photo/worker.mjs",document.baseURI);
      const cold = !worker.current;
      const job = worker.current ??= new Worker(url,{type:"module"});
      const started = performance.now();
      const request = controller.current = new AbortController();
      job.onerror = () => cancel("photoMathFailed");
      job.onmessage = ({data}) => {
        if (worker.current !== job) return;
        if (data.corrupt) { void removeAssets().catch(()=>{}); return; }
        if (data.error) return cancel("photoMathFailed");
        setBusy(false);
        setAnswer(data);
        setEdited(false);
        arrived.current = true;
        setStatus(!data.truncated && pictureSource(data.source) ? "photoMathDone" : "photoMathRefused");
      };
      // a render for every network chunk would be wasted. Only a new whole percent or megabyte is kept
      let shown = "";
      const assets = cold ? await loadAssets(request.signal, next => {
        const step = next.total ? Math.floor(100 * next.received / next.total) + "%" : Math.floor(next.received / 1e6) + "MB";
        if (step === shown || request.signal.aborted) return;
        shown = step;
        setDownload(next);
      }) : [];
      if (worker.current !== job || request.signal.aborted) return;
      setDownload(undefined);
      const wait = performance.now() - started;
      job.postMessage({pixels,assets,wait},[pixels.data.buffer,...assets]);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      cancel("photoMathFailed");
    }
  }

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    return [Math.min(el.width,Math.max(0,Math.round((event.clientX-rect.left)*el.width/rect.width))),
      Math.min(el.height,Math.max(0,Math.round((event.clientY-rect.top)*el.height/rect.height)))];
  }

  function keep() {
    if (!parsed || !box || !picture) return;
    const el = canvas.current!;
    const crop = document.createElement("canvas");
    crop.width = box.width;
    crop.height = box.height;
    crop.getContext("2d")!.drawImage(el,-box.x,-box.y);
    const page = doc.pages.find(p=>p.number===picture.page) ?? doc.pages[0];
    const sx = page ? page.width/el.width : 1;
    const sy = page ? page.height/el.height : 1;
    const origin = { page:page?.number ?? 1, region:{ x:box.x*sx,y:box.y*sy,width:box.width*sx,height:box.height*sy } };
    const id = doc.blocks.reduce<number>((last,b)=>Math.max(last,(b as {id:number}).id),0)+1;
    const block = { id, origin, type:"equation", fromPhoto:true, display:true, latex:parsed.source,
      runs:[{text:parsed.step.whole,confidence:1,origin,status:"confirmed"}] };
    accept({...doc,blocks:[...doc.blocks,block]});
    previews.current.set(block, {url:crop.toDataURL(),marked:parsed.marked});
    setAnswer(undefined);
    setStatus("photoMathKept");
  }

  const locked = busy || !!answer;
  const el = canvas.current;
  return <details data-testid="photo">
    <summary style={{minHeight:44,cursor:"pointer"}}>{t("photoMathTitle")}</summary>
    <p>{t("photoMathSize")}</p>
    {list.map((item,i)=><Button key={i} disabled={locked} onClick={()=>select({...item})}>
      {t(item.page ? "photoMathPage" : "photoMathPicture",{number:i+1})}
    </Button>)}
    <label>{t("photoMathFile")}
      <input ref={input} style={{...control,padding:"10px 0"}} type="file" accept="image/png,image/jpeg,image/webp" disabled={locked}
        onChange={e=>{ const f=e.target.files?.[0]; if(f) select({...image(f),name:f.name}); e.target.value=""; }}/>
    </label>
    {/* the amount moves with every chunk, so only each tenth is said; the bar and the exact figure are there to look at */}
    <p role="status" className={download ? "sr-only" : undefined}>{download ? downloading(download, true) : status && t(status)}</p>
    {download && <div>
      <p aria-hidden="true">{downloading(download, false)}</p>
      {/* a bar with no known end would animate, so it is only drawn when the total is known */}
      {download.total ? <progress aria-label={t("photoMathProgress")} max={download.total} value={download.received}
        style={{display:"block",width:"100%",maxWidth:"30em",height:16}}/> : null}
    </div>}
    <div style={{position:"relative",width:"fit-content",maxWidth:"100%"}} hidden={!box}>
      {/* drawing needs every direction of a drag, so the canvas keeps touch-action none while a box can be
          drawn. It is never taller than 60% of the window, so a finger always has room above or below it to
          scroll the page. The size and position fields set the same box without dragging */}
      <canvas role="img" data-source={box && picture?.name} ref={canvas} aria-label={t("photoMathCanvas")}
        style={{display:"block",maxWidth:"100%",maxHeight:"60svh",touchAction:locked?"auto":"none"}}
        onPointerDown={e=>{ if(!locked){ e.currentTarget.setPointerCapture(e.pointerId); start.current=point(e); } }}
        onLostPointerCapture={()=>{start.current=null;}}
        onPointerMove={e=>{
          if(!start.current || locked) return;
          const [x,y]=point(e);
          const [a,b]=start.current;
          if(x!==a && y!==b) setBox({x:Math.min(a,x),y:Math.min(b,y),width:Math.abs(x-a),height:Math.abs(y-b)});
        }} />
      {el && box && <span style={{position:"absolute",pointerEvents:"none",outline:"2px solid black",border:"3px dashed white",
        left:100*box.x/el.width+"%",top:100*box.y/el.height+"%",width:100*box.width/el.width+"%",height:100*box.height/el.height+"%"}}/>}
    </div>
    {picture && <Button disabled={busy} onClick={() => {
      if (!window.confirm(t("losePhoto"))) return;
      setLastPhoto(picture);
      setPicture(undefined);
      setBox(undefined);
      setAnswer(undefined);
      if (canvas.current) canvas.current.width = 0;
      setStatus("photoDeleted");
      input.current?.focus();
    }}>{t("deletePhoto")}</Button>}
    {!picture && lastPhoto && <Button onClick={() => {
      select(lastPhoto);
      setLastPhoto(undefined);
      input.current?.focus();
    }}>{t("undoDelete")}</Button>}
    {box && el && <fieldset disabled={locked}>
      <legend>{t("photoMathBox")}</legend>
      {(Object.keys(fields) as (keyof Box)[]).map(field=>{
        const min = field==="x" || field==="y" ? 0 : 1;
        const max = {x:el.width-1,y:el.height-1,width:el.width-box.x,height:el.height-box.y}[field];
        return <label key={field}>{t(fields[field])}
          <input type="number" min={min} max={max} style={{...control,width:"7em"}} value={box[field]} onChange={e=>{
            const value = Math.min(max,Math.max(min,Number(e.target.value)));
            const next = {...box,[field]:Math.round(value)};
            setBox({...next,width:Math.min(next.width,el.width-next.x),height:Math.min(next.height,el.height-next.y)});
          }}/>
        </label>;
      })}
      <Button onClick={read}>{t("photoMathRead")}</Button>
    </fieldset>}
    {busy && <Button onClick={()=>cancel("photoMathCancelled")}>{t("photoMathCancel")}</Button>}
    {answer && <>
      <p ref={result} tabIndex={-1}>{t("photoMathCheck")}</p>
      <label>{t("photoMathEdit")}
        <textarea dir="ltr" style={control} data-load={answer.load} data-elapsed={answer.elapsed} value={answer.source}
          onChange={e=>{setAnswer({...answer,source:e.target.value,truncated:false});setEdited(true);setStatus(undefined);}} />
      </label>
      {!parsed && edited && <ErrorMessage>{t("photoMathRefused")}</ErrorMessage>}
      <div ref={setPreview} style={{overflow:"auto"}} dangerouslySetInnerHTML={{__html:parsed?.marked ?? ""}}/>
      {parsed && preview && <Equations key={parsed.source} equations={[{element:preview,source:parsed.source}]}
        chosen={()=>null} show={node=>node.scrollIntoView({block:"nearest"})} say={say}/>}
      <Button disabled={!parsed} onClick={keep}>{t("photoMathKeep")}</Button>
      <Button onClick={()=>{setAnswer(undefined);setStatus(undefined);}}>{t("photoMathDiscard")}</Button>
    </>}
    <Button disabled={busy} onClick={async ()=>{
      if (!window.confirm(t("loseModel"))) return;
      cancel("photoMathRemoving");
      try {
        await removeAssets();
        setStatus("photoMathRemoved");
      } catch { setStatus("photoMathFailed"); }
    }}>{t("photoMathRemove")}</Button>
    {accepted.map((item,i)=><figure key={i}>
      <figcaption>{t("photoMathCheck")}</figcaption>
      <img src={item.url} alt={t("photoMathCrop")}/>
      <div style={{overflow:"auto"}} dangerouslySetInnerHTML={{__html:item.marked}}/>
    </figure>)}
  </details>;
}
