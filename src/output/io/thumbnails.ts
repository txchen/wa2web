import { PROFILE_REVISION, readSave } from "./store.ts";

// Disposable, at most one image per manual slot. Serialize reads behind
// in-flight encodes so the newly rendered save card gets its own picture.
const table="manual";
let pending=Promise.resolve();
type Thumbnail={revision:string|null;at:string;image:Blob};

function transact<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>) {
  return new Promise<T>((resolve,reject)=>{
    const open=indexedDB.open("wa2.thumbnails",1);
    open.onupgradeneeded=()=>open.result.createObjectStore(table);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      try {
        const tx=db.transaction(table,mode);
        tx.onabort=()=>reject(tx.error);
        const request=run(tx.objectStore(table));
        tx.oncomplete=()=>resolve(request.result);
      } catch(error) { reject(error); }
      finally { db.close(); }
    };
  });
}

function encode(canvas:HTMLCanvasElement,type:string) {
  return new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,type,.78));
}

export function updateThumbnail(slot:number,at:string,stage:HTMLCanvasElement|null) {
  try {
    const revision=localStorage.getItem(PROFILE_REVISION);
    const canvas=document.createElement("canvas");
    canvas.width=320;
    canvas.height=180;
    const ctx=canvas.getContext("2d");
    if (!stage || !ctx) return discardThumbnail(slot);
    ctx.drawImage(stage,0,0,320,180);
    pending=pending.then(async()=>{
      const webp=await encode(canvas,"image/webp").catch(()=>null);
      const image=webp?.type==="image/webp" ? webp : await encode(canvas,"image/jpeg");
      if (localStorage.getItem(PROFILE_REVISION)!==revision || readSave(slot)?.at!==at) return;
      if (image) await transact("readwrite",store=>store.put({revision,at,image},slot));
      else await transact("readwrite",store=>store.delete(slot));
    }).catch(()=>{ /* A missing or stale picture always falls back to scenery. */ });
  } catch { discardThumbnail(slot); }
}

export function discardThumbnail(slot?:number) {
  pending=pending.then(()=>transact("readwrite",store=>slot===undefined ? store.clear() : store.delete(slot)))
    .catch(()=>{ /* Storage can be unavailable. */ });
}

export async function loadThumbnail(slot:number,at:string) {
  try {
    await pending;
    const row:Thumbnail|undefined=await transact("readonly",store=>store.get(slot));
    if (row?.at===at && row.revision===localStorage.getItem(PROFILE_REVISION)) return row.image;
  } catch { /* Optional cache. */ }
}
