import {bgUrl,getImage,soundUrl,type Manifest} from "../io/manifest.ts";
import {preloadImage,preparedImages} from "./imageCache.ts";
import {CardLoad} from "./cardLoad.ts";
import {audio} from "../audio/audio.ts";
import {paintExposure} from "./paintExposure.ts";
import {exposureRGB} from "../../core/exposure.ts";
import {interludeAssets,interludePlan,logoPose} from "../../core/interludeScript.ts";
import {WeatherField} from "./weatherField.ts";
import {Wipe} from "./transitions.ts";
import {alphaAt} from "./builtinWipe.ts";

const frameMs=1000/60;
const opacity=(v:number)=>alphaAt(Math.min(1,Math.max(0,v)))/255;

function cardFiles(label:number,m:Manifest,scope:string) {
  return interludeAssets(label).map(name=>bgUrl(m,scope,name));
}

/** CATCH is a blocking subroutine. Its clock, sound, wipe buffers and
 * particle field exist only for this call and never enter a save slot. */
export class InterludeLayer {
  // The preceding Wait can be tapped away without ever entering CATCH.
  // Register a cancellable hint, not an untracked reader. The constructor
  // adopts these transfers before the caller releases the hint.
  static async prepareCard(label:number,manifest:Manifest,scope:string,signal:AbortSignal) {
    if (signal.aborted || ![0,1,100,101,102].includes(label)) return;
    const files:string[]=[];
    for (const url of cardFiles(label,manifest,scope)) {
      if (!url) return;
      files.push(url);
      preloadImage(url,signal,"chapter");
    }
    // The first visual is the blocking operation. Only after it is
    // available give spare time to the compressed, still silent cue.
    const sound=soundUrl(manifest,scope,interludePlan(label).sound);
    if (sound && await preparedImages(files,signal) && !signal.aborted)
      await audio.preloadEffect(sound,signal);
  }
  private readonly plan:ReturnType<typeof interludePlan>;
  private readonly urls:(string|null)[];
  private readonly snow?:WeatherField;
  private wipe?:Wipe;
  private elapsed=0;
  private snowTime=0;
  private sounded=false;
  loading=true;
  private readonly load=new CardLoad();
  dispose() {this.load.dispose();}

  constructor(label:number,manifest:Manifest,scope:string){
    this.plan=interludePlan(label);
    this.urls=cardFiles(label,manifest,scope);
    if (this.plan.weather) this.snow=new WeatherField(this.plan.weather,true,manifest,scope);
    for(const url of this.urls) if(url) getImage(url);
  }

  advance(ms:number) {
    this.elapsed+=ms;
    if (!this.sounded && this.elapsed>=this.plan.soundAt*frameMs) {
      this.sounded=true;
      return this.plan.sound;
    }
  }

  draw(ctx:CanvasRenderingContext2D){
    const images=this.urls.map(url=>url ? getImage(url) : undefined);
    this.loading=this.load.track(this.urls,images);
    const p=this.plan;
    // Label 0 enters from a white plate. Hold that initial exposure
    // while the logo textures decode, even when the base stage is black.
    if (this.loading) {
      ctx.save();
      ctx.fillStyle=p.kind==="logo" && p.enter.from===255 ? "#fefefe" : "#000";
      ctx.fillRect(0,0,1280,720);
      ctx.restore();
      return;
    }
    const frame=this.elapsed/frameMs;
    const place=(i:number,x:number,y:number,alpha:number,w?:number,h?:number)=>{
      const img=images[i];
      if (!img?.naturalWidth || alpha<=0) return;
      ctx.globalAlpha=alpha;
      ctx.drawImage(img,x,y,w??img.naturalWidth,h??img.naturalHeight);
      ctx.globalAlpha=1;
    };
    const ticks=Math.max(0,frame-p.snowAt);
    const dt=ticks-this.snowTime;
    this.snowTime=ticks;
    ctx.save();
    ctx.globalAlpha=1;
    ctx.fillStyle="black";
    ctx.fillRect(0,0,1280,720);
    if (p.kind==="logo") {
      if (frame<p.clearAt) {
        if (frame>=p.snowAt) this.snow!.behind(ctx,dt);
        const {alpha,x,y,a,b}=logoPose(this.elapsed-p.timerAt*frameMs);
        // Equal priority: higher object IDs are drawn first.
        // Width and height are truncated independently into integer
        // locals L22 / L7 before the script positions the lower edge.
        const height=Math.trunc(256*a);
        place(3,129,243,alpha,Math.trunc(512*b),Math.trunc(256*b));
        place(2,186,224-height,alpha,Math.trunc(512*a),height);
        place(1,167,y,alpha);
        place(0,x,237,alpha);
        if (frame>=p.snowAt) this.snow!.above(ctx,dt,true);
        const leaving=frame>=p.fadeAt;
        const start=leaving?p.fadeAt:p.enterAt;
        const cue=leaving?p.exit:p.enter;
        paintExposure(ctx,frame<start ? [cue.from,cue.from,cue.from] :
          exposureRGB(cue,(frame-start)*frameMs));
      }
    } else if (frame>=p.start && frame<p.fadeAt+p.fadeFrames) {
      const phase=(frame-p.wipeAt)/p.wipeFrames;
      if (phase<1) place(0,0,0,p.enter ? 1 : opacity((frame-p.start)/120));
      const second=images[1];
      if (phase>=1 && second) ctx.drawImage(second,0,0);
      else if (phase>0 && second) {
        const mask=images[2];
        if (mask) {
          this.wipe??=new Wipe(mask,p.code);
          this.wipe.paint(ctx,second,phase);
        } else {
          ctx.globalAlpha=opacity(phase);
          ctx.drawImage(second,0,0);
          ctx.globalAlpha=1;
        }
      }
      this.snow?.above(ctx,dt,false);
      if (p.enter) paintExposure(ctx,exposureRGB(p.enter,this.elapsed-p.start*frameMs));
      if (frame>=p.fadeAt) {
        ctx.globalAlpha=opacity((frame-p.fadeAt)/p.fadeFrames);
        ctx.fillRect(0,0,1280,720);
      }
    }
    ctx.restore();
  }
}
