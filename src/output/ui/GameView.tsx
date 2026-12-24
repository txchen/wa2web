import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReadingMenu } from "./ReadingMenu";
import { ReadingToolbar } from "./ReadingToolbar";
import { setReaderScene } from "../../input/browserBack";
import { HistoryPanel } from "./HistoryPanel";
import { Calendar } from "./Calendar";
import { CalendarLayer } from "../video/calendarLayer";
import { usePortrait } from "./portrait";
import { useInputPrefs } from "../../input/input";
import { bindGameKeys } from "../../input/bindings";
import { ReadingLayer, type ReadingHandle } from "./ReadingLayer";
import type { Runner } from "../../core/runner";
import type { GameAction, Panel } from "../../core/actions";
import { GameSession } from "../../core/session";
import { SceneLibrary } from "../io/scenes";
import { SceneStatus, type SceneRequest } from "./SceneStatus";
import { StoryMovie } from "./StoryMovie";
import { useAutoRead } from "./useAutoRead";
import { LoadIndicator } from "./LoadIndicator";
import { beginLoad, clearLoads, recentFailures } from "../io/loadStatus";
import { bindReading, markRead, hasRead } from "../io/reading";
import { audio } from "../audio/audio";
import { assetScope, sceneryPreview } from "../io/manifest";
import { entryPlate, indexedPlate, nextCalendar, permitsPreload, permitsConstrainedPreload, savedFrame } from "../video/lookahead";
import { readerPreload } from "../video/readerPreload";
import { FrameImages, cachedImage, getImage, interimPlate, preloadImage, prepareSavedFrame, prepareSavedPreview } from "../video/imageCache";
import { quickScenery, rememberQuickScenery } from "../video/quickScenery";
import { Stage } from "../video/stage";
import { bindGallery } from "../io/gallery";
import { paintExposure } from "../video/paintExposure";
import { InterludeLayer } from "../video/interlude";
import { captureSound, prepareRestore, restoreSound } from "../audio/sound";
import type { Manifest } from "../io/manifest";

import { gameFlags, progressSession, readAuto, readQuick, rememberTab, unlock, type SaveBlob,
  writeAuto, writeCheckpoint, writeQuick, writeSave, type Settings } from "../io/store";
import { noteChoice, noteSelection } from "../io/journey";
import { clearPendingChoice, rememberChoice, type PendingChoice } from "../io/pendingChoice";

interface Props {
  manifest: Manifest;
  prepared?:SceneLibrary;
  startScene: string;
  startIdx?: number;
  /** saved sprites/bg/filter state to restore on resume */
  startBlob?: SaveBlob | null;
  startSelection?:PendingChoice;
  settings: Settings;
  onExit: () => void;
  onSettings: () => void;
}

const W = 1280;
const H = 720;
/** render the canvas at device pixel ratio (capped) for crisp hi-DPI text */
const DPR = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

export default function GameView(props: Props) {
  const { manifest, settings, onExit, onSettings } = props;
  const [profile]=useState(progressSession);
  useEffect(()=>bindGallery(profile),[profile]);
  useEffect(()=>bindReading(profile),[profile]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [buffering,setBuffering]=useState<string|null>(null);
  const stageRef = useRef<Stage | null>(null);
  const frameImages=useMemo(()=>new FrameImages(),[]);
  const firstRestore=useRef<{runner:Runner;local?:ReturnType<typeof quickScenery>|null}>();
  const redraw = useRef(true);
  const readingRef = useRef<ReadingHandle>(null);
  const [motion] = useState(()=>window.matchMedia?.("(prefers-reduced-motion: reduce)"));
  const [, force] = useState(0);
  const [toast,setToast]=useState<string|null>(null);
  const [isFs,setIsFs]=useState(false);
  const {keys}=useInputPrefs();
  const exitRef=useRef(onExit);
  exitRef.current=onExit;
  const pending = useRef<AbortController|null>(null);
  const restoringFrame=useRef<AbortController>();
  const library=useMemo(()=>props.prepared ?? new SceneLibrary(manifest),[manifest,props.prepared]);
  const preload=useMemo(()=>readerPreload(manifest,library,setBuffering,()=>{
    const stage=stageRef.current;
    return !!stage && !redraw.current && !stage.loadingPlate && !stage.loadingLayers;
  }),[manifest,library]);
  const {chapter,movieHandoff}=preload;
  const [request,setRequest] = useState<SceneRequest|null>(null);
  const interlude = useRef<InterludeLayer | CalendarLayer | null>(null);

  const session:GameSession=useMemo(()=>{
    let prepared:ReturnType<typeof prepareRestore>;
    let first:string|undefined;
    let warmWait:((elapsed:number)=>void)|undefined;
    const currentProfile=()=>profile===progressSession();
    const canWarm=():boolean=>!game.skip && !game.panel;
    const game:GameSession=new GameSession({
      manifest,returnSites:__RETURN_SITES__,
      now:()=>new Date().toISOString(),
      changed:()=>{redraw.current=true;force(n=>n+1);},
      toast:setToast,exit:()=>exitRef.current(),
      closeMenu:()=>requestAnimationFrame(()=>{
        // Space should advance rather than reactivate the old menu button.
        const el=document.activeElement;
        if (el instanceof HTMLButtonElement && !el.closest(".overlay, dialog")) el.blur();
      }),
      reading:()=>readingRef.current,
      weather:r=>stageRef.current?.weatherSnapshot(r)??r.weather,
      playback:audio,captureSound,
      restoreSound:state=>{restoreSound(state,prepared);prepared=undefined;},
      leaveVoice:()=>audio.leaveVoiceLine(),
      voicePlaying:()=>audio.voicePlaying(),
      voiceBusy:channel=>audio.voiceBusy(channel),
      effectBusy:channel=>audio.effectBusy(channel),
      flags:gameFlags,unlock:flags=>unlock(flags,profile),hasRead,markRead,
      noteChoice:save=>currentProfile() ? noteChoice(save) : undefined,
      noteSelection:(route,save,choice)=>{if (currentProfile()) noteSelection(route,save,choice);},
      rememberChoice:(save,trail)=>currentProfile() && rememberChoice(manifest,save,trail),
      clearChoice:clearPendingChoice,
      cancelMovieHandoff:()=>{
        movieHandoff.cancel();
        setBuffering(null);
      },
      autosave:(save,preserve)=>{
        setReaderScene(save.scene);
        return currentProfile() && writeAuto(save,preserve);
      },
      updateOffset:(previous,next)=>readAuto()?.at!==previous.at || (currentProfile() && writeAuto(next)),
      save:writeSave,readQuick,checkpoint:writeCheckpoint,
      writeQuick:point=>{
        if (!writeQuick(point)) return false;
        rememberQuickScenery(manifest,point);
        return true;
      },

      async loadScene(id,blob,transition) {
        preload.enter(id,!!blob);
        pending.current?.abort();
        restoringFrame.current?.abort();
        const controller = pending.current = new AbortController();
        setRequest(null);
        const sceneLoad=beginLoad("script",id);
        // Keep the previous frame readable on short transitions. Only a
        // sustained stall needs a modal dialog with an exit action.
        const slow = setTimeout(()=>setRequest({id}),2500);
        const timeout = setTimeout(()=>controller.abort(),15000);
        const clear = () => { clearTimeout(slow); clearTimeout(timeout);sceneLoad.finish(); };
        controller.signal.addEventListener("abort",clear,{once:true});
        try {
          const pendingData=library.load(id,controller.signal);
          first=!blob ? indexedPlate(manifest,{scene:id,label:transition?.label,idx:transition?.idx},game.reduced) : undefined;
          if (first && canWarm()) chapter.entry(id,first);
          const restoring=blob?.route && !transition && permitsPreload();
          prepared=restoring ? prepareRestore(blob.sound,controller.signal) : undefined;
          const saved=blob?.route && !transition ? savedFrame(manifest,blob) : undefined;
          const frame=restoring ? saved : undefined;
          if (saved?.size) frameImages.discardExcept(saved);
          if (saved?.size) restoringFrame.current=controller;
          if (frame?.size) prepareSavedFrame(frame,controller.signal);
          // Fetch the matching thumbnail alongside the script, never ahead of
          // the player's choice. A 3G entry preview already serves this role.
          const compactRestore=saved?.size && manifest.savePreviews && permitsConstrainedPreload();
          if (saved && compactRestore) void prepareSavedPreview(saved,controller.signal);
          const preview=saved && blob && sceneryPreview(manifest,id,blob.bg??blob.bgStems?.[0]??"");
          const cold=preview && saved?.has(preview.original) && !cachedImage(preview.original) && !cachedImage(preview.url);
          if (cold && preview.original!==preview.url &&
              (restoring || (compactRestore && !manifest.losslessPlates?.includes(preview.original))))
            preloadImage(preview.url,controller.signal,"chapter");
          // A usable script is sufficient to resume reading. The stage
          // adopts the outstanding image transfers on its first frame.
          const data=await pendingData;
          controller.signal.throwIfAborted();
          return data;
        } finally { clear(); }
      },
      sceneReady(data,runner,blob) {
        const {id,program}=data;
        pending.current=null;
        interlude.current?.dispose();
        interlude.current = null;
        firstRestore.current=blob?.route ? {runner} : undefined;
        library.commit(data);
        if (!blob && !first && canWarm())
          chapter.entry(id,entryPlate(manifest,{scene:id,idx:runner.idx},program,game.reduced));
        document.title = `${id < "2001" ? "IC 章" : id < "3001" ? "CC 章" : id < "5000" ? "Coda 章" : "追加小说"} · WHITE ALBUM 2 ～closing chapter～`;
        setRequest(null);
      },
      sceneFailed(id,error,invalidSave,retry) {
        const timedOut=!!pending.current?.signal.aborted;
        pending.current?.abort();
        pending.current=null;
        chapter.cancel();
        console.warn("Scene load failed",id,error);
        setRequest(invalidSave && !timedOut ? {id,invalidSave} : {id,offline:!navigator.onLine,timedOut,retry});
      },

      waitStarted(runner,wait) {
        const {step}=wait;
        warmWait=preload.duringWait(game,runner,wait);
        if (step.calendar) {
          interlude.current=frameImages.include(()=>new CalendarLayer(step.calendar!));
        } else if (step.card!==undefined) {
          interlude.current=frameImages.include(()=>new InterludeLayer(step.card!,manifest,assetScope(manifest,runner.scene)));
        }
      },
      waitFrame(wait,ms) {
        warmWait?.(wait.elapsed);
        if (interlude.current?.advance(ms)!==undefined) preload.releaseLogo();
      },
      waitEnded(runner,{step,chapterPause},tapped) {
        warmWait=undefined;
        if (tapped && (interlude.current || chapterPause)) preload.releaseLogo();
        interlude.current?.dispose();
        interlude.current=null;
        if (tapped && (step.actor || step.plate || stageRef.current?.loadingPlate))
          stageRef.current?.finishTransition(runner);
      },
    },settings);
    game.reduced=!!motion?.matches;
    return game;
  },[manifest,library,preload,frameImages,profile,motion]);
  session.settings=settings;
  const dispatch=useCallback((action:GameAction)=>session.dispatch(action),[session]);
  useEffect(()=>bindGameKeys(session,dispatch),[session,dispatch]);
  useEffect(()=>{
    if (!motion) return;
    const changed=()=>dispatch({type:"reducedMotion",enabled:motion.matches});
    motion.addEventListener("change",changed);
    return ()=>motion.removeEventListener("change",changed);
  },[motion,dispatch]);

  const {line:visibleLine,hidden,auto:autoOn,skip:skipOn,reduced:reducedMotion,calendar:calCard,
    movie:movieParts,movieIndex:movieIdx,panel,endCard,liveText}=session;
  const menuEntry=panel && panel!=="history" ? panel : null;
  const menuOpen=!!menuEntry;
  const backlog=useMemo(()=>panel==="history" ? session.log.slice(-200).reverse() : null,[panel,session]);
  const dateScene=session.runner?.scene??props.startScene;
  const {sample,field}=usePortrait(canvasRef,!hidden && settings.windowStyle==="modern" &&
    dateScene<"5000" && !movieParts);
  const onMovieBuffered=useCallback((ready:boolean,remainingMs?:number)=>
    preload.buffered(session,ready,remainingMs),[preload,session]);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    const runner = session.runner;
    if (!cv || !runner || pending.current) return;
    if (!redraw.current && session.wait===null && !stageRef.current?.needsRedraw &&
        !interlude.current) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    redraw.current=false;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.save();
    const ascp = assetScope(manifest, runner.scene);
    const stage = stageRef.current ??= new Stage();
    const bgUrls=frameImages.draw(()=>{
      const bgUrls = stage.draw(ctx, runner, manifest, ascp, !session.reduced && !session.skip,session.stageTime);
      if (firstRestore.current?.runner===runner) {
        if (stage.frameReady) firstRestore.current=undefined;
        else {
          // During a normal transition keep the outgoing frame. A slot load
          // can come from a completely different route: never leave those
          // characters behind the new dialogue when one transfer stalls.
          ctx.clearRect(0,0,W,H);
          const preview=sceneryPreview(manifest,runner.scene,runner.bg??runner.bgStems?.[0]??"");
          if (preview && preview.original===bgUrls[0]) {
            const restore=firstRestore.current;
            const ready=cachedImage(preview.original) || cachedImage(preview.url) ||
              (preview.url!==preview.original && (permitsPreload() || permitsConstrainedPreload()) &&
                (manifest.losslessPlates?.includes(preview.original) ? interimPlate(preview.original) : getImage(preview.url)));
            if (!ready && restore.local===undefined) restore.local=quickScenery(preview.original) ?? null;
            const plate=ready || (restore.local?.original===preview.original && restore.local.canvas);
            if (plate) {
              ctx.drawImage(plate,0,0,W,H);
              paintExposure(ctx,runner.light(!session.reduced && !session.skip));
            }
          }
        }
      }
      interlude.current?.draw(ctx);
      return bgUrls;
    });
    const [dx,dy]=stage.messageOffset;
    const surface=cv.parentElement!;
    if (dx || dy) {
      // The canvas uses object-fit:contain. The reading layer also covers
      // the letterbox, so its own width is not the coordinate scale.
      const scale=Math.min(cv.clientWidth/W,cv.clientHeight/H);
      surface.style.setProperty("--shake-offset",dx*scale+"px "+dy*scale+"px");
    } else if (surface.style.getPropertyValue("--shake-offset")) {
      surface.style.removeProperty("--shake-offset");
    }
    // text box and choice controls live in a separate, resolution-independent layer.
    const choices = session.choices;
    ctx.restore();
    sample();
    // test hook: lets the headless acceptance run detect and click choices
    (window as unknown as { __wa2?: unknown }).__wa2 = {
      options: choices.map(c => c.text),
      choices: choices.length,
      get rects() { return readingRef.current?.rects() ?? []; },
      get hover() {
        return choices.length ? session.selected : -1;
      },
      scene: runner.scene,
      get deadline() { return runner.dialogueDeadline; },
      get clockMs() { return runner.clockMs; },
      get layerMs() { return runner.layerMs; },
      get truncated() { return readingRef.current?.hasMore() ?? false; },
      line: session.line?.excerpt.slice(0, 16) ?? null,
      paragraph: runner.paragraph,
      paragraphs: runner.paragraphs,
      get reveal() { return Math.floor(session.reveal); },
      textLen: session.line?.textLen ?? 0,
      get movie() {
        const mp = session.movie;
        return mp ? [session.movieIndex, mp.length] : null;
      },
      bg: runner.bg,
      stems: runner.bgStems,
      bgUrls,
      ascp,
      get voice() {
        return audio.lastVoice;
      },
      get voicePlays() {
        return audio.voicePlays;
      },
      get sePlays() {
        return audio.sePlays;
      },
      get idx() {
        return session.runner?.idx ?? -1;
      },
      get startIdx() {
        return props.startIdx;
      },
      get sprCount() {
        return Object.keys(session.runner?.sprites ?? {}).length;
      },
      get sprKeys() {
        return Object.keys(session.runner?.sprites ?? {});
      },
      get evs() {
        return (session.runner?.events ?? []).slice(0, 5).map((e) => e.t);
      },
      get bgFading() {
        return stage.fading;
      },
      get choiceFading() {
        return readingRef.current?.fading() ?? false;
      },
      get audioState() {
        return audio.state();
      },
    };
  }, [manifest,session]);

  // typewriter + render loop
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const cv=canvasRef.current;
    const resetTime = () => {
      // A suspended tab can receive no wait frames at all while hidden.
      // Resume both the stage and a pending scripted fade from this point.
      last=performance.now();
      redraw.current=true;
    };
    document.addEventListener("visibilitychange",resetTime);
    const restored=()=>{
      stageRef.current?.restoreSurface();
      resetTime();
    };
    cv?.addEventListener("contextrestored",restored);
    const tick = (now: number) => {
      const dt=Math.max(0,now-last);
      last=now;
      const stage=stageRef.current;
      const pendingArt=stage?.loadingLayers || stage?.loadingPlate;
      const paused=session.loading || document.hidden || !!session.panel ||
        !!document.querySelector(".overlay, .controls-guide[open]");
      if (!document.hidden) {
        const before=session.stageTime;
        session.tick(dt,{
          paused,readingBlocked:!!document.querySelector(".overlay,dialog[open]"),
          ensemblePending:audio.waitingForEnsemble,concertPending:audio.waitingForConcert,
          animateLayers:!!stage?.hasLayers && !redraw.current,
        });
        if (session.line) readingRef.current?.reveal(Math.floor(session.reveal));
        if (!paused) readingRef.current?.tickWindow(session.stageTime-before);
      }
      if (!paused || pendingArt || redraw.current) draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange",resetTime);
      cv?.removeEventListener("contextrestored",restored);
    };
  },[draw,session]);

  useEffect(()=>{
    const saveTab=()=>{
      const saved=session.suspend();
      rememberTab(profile===progressSession() ? saved : null);
    };
    // On mobile, backgrounding may be the last notification before discard.
    const background=()=>{if (document.hidden) saveTab();};
    document.addEventListener("visibilitychange",background);
    window.addEventListener("pagehide", saveTab);
    return () => {
      document.removeEventListener("visibilitychange",background);
      window.removeEventListener("pagehide", saveTab);
    };
  },[profile,session]);

  useEffect(() => {
    const debug=window as unknown as {__wa2Load?:unknown;__wa2Audio?:unknown;__wa2?:unknown};
    debug.__wa2Load = (id: string) => session.start(id);
    debug.__wa2Audio = audio;
    return ()=>{
      delete debug.__wa2Load;
      delete debug.__wa2Audio;
      delete debug.__wa2;
    };
  }, [session]);

  useEffect(()=>preload.watchNetwork(session),[preload,session]);
  const dateHint=session.wait && session.runner ? nextCalendar(session.runner) : undefined;
  useEffect(()=>preload.calendar(session,dateHint),[preload,session,dateScene,dateHint,skipOn,reducedMotion,panel]);
  useEffect(()=>preload.reading(session),
    [preload,session,visibleLine,skipOn,panel,hidden,reducedMotion,settings.timedDialogue]);

  useEffect(() => {
    if (!audio.ensure()) setToast("当前浏览器不支持 Web Audio，剧情将静音播放");
    const diagnostics=window as Window & {__wa2LoadFailures?:typeof recentFailures};
    diagnostics.__wa2LoadFailures=recentFailures;
    void session.start(props.startScene,props.startBlob,props.startSelection);
    return () => {
      session.cancel();
      preload.cancel();
      frameImages.discardExcept();
      stageRef.current?.dispose();
      interlude.current?.dispose();
      delete diagnostics.__wa2LoadFailures;
      clearLoads();
      pending.current?.abort();
      restoringFrame.current?.abort();
      audio.stopAll();
    };
  }, [props.startScene, props.startBlob, session]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1400);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const onFs = () => setIsFs(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);
  const openMenu=(panel:Panel="menu")=>dispatch({type:"openPanel",panel});
  const closeMenu=()=>dispatch({type:"closePanel"});
  const quick=(mode:"save"|"load")=>dispatch({type:mode==="save" ? "quickSave" : "quickLoad"});
  useAutoRead(autoOn && !hidden && !panel && !request && !movieParts && !endCard);

  const videoUrl = movieParts ? movieParts[movieIdx] ?? null : null;
  const movieSource=videoUrl ?? buffering;

  // movies carry their own audio: dip the music bus underneath them
  useEffect(() => {
    audio.setBgmDuck(videoUrl !== null);
    return () => audio.setBgmDuck(false);
  }, [videoUrl]);


  return (
    <div className="stage" style={field ? {
      "--reading-scale":Math.max(1,settings.textSize*settings.lineSpacing/10000)
    } as React.CSSProperties : undefined}>
      {request && <SceneStatus request={request} exit={onExit} />}
      <LoadIndicator hidden={!!request || menuOpen || !!backlog || !!endCard || skipOn} />
      <canvas
        ref={canvasRef}
        width={W * DPR}
        height={H * DPR}
        role="img"
        aria-label={`游戏画面：点击或按空格继续，↑↓ 选择分支，${keys.log.toUpperCase()} 打开历史`}
      />
      {field}
      <ReadingLayer
        ref={readingRef}
        dispatch={dispatch}
        interruptible={autoOn || skipOn}
        canReplay={!!session.sound.voice0?.url}
        onReadOffset={(line,offset)=>{if (line===session.line) dispatch({type:"readOffset",offset});}}
        held={session.held}
        animated={!session.reduced && !skipOn && !session.line?.skipped}
        line={session.line}
        choices={session.choices}
        rows={session.rows}
        selected={session.selected}
        typography={settings}
        hidden={hidden}
        blocked={!!request || menuOpen || !!backlog || !!videoUrl || !!endCard}
      />
      {movieSource && <StoryMovie key={movieSource} src={movieSource} inactive={!videoUrl}
        onBuffered={onMovieBuffered} onFinish={()=>dispatch({type:"movieEnded"})} />}
      <ReadingToolbar hidden={hidden || menuOpen || !!backlog || !!endCard || !!interlude.current || !!videoUrl}
        dialogue={!!(session.line || session.held) && !session.choices.length}
        mode={autoOn ? "自动" : skipOn ? "跳过" : undefined}>
        {wideStrip => <>
          {wideStrip && <>
            <button data-tool="qsave" aria-label="快速存档" title={`快速存档 (${keys.quickSave.toUpperCase()})`}
              onClick={e=>{e.currentTarget.blur();quick("save");}}><span>快存</span></button>
            <button data-tool="qload" aria-label="快速读档" title={`快速读档 (${keys.quickLoad.toUpperCase()})`}
              onClick={e=>{e.currentTarget.blur();quick("load");}}><span>快读</span></button>
            <button data-tool="menu" aria-label="菜单" title="菜单 (Esc)" onClick={()=>openMenu()}><span>菜单</span></button>
            <button data-tool="save" aria-label="存档" title="存档" onClick={()=>openMenu("save")}><span>存档</span></button>
            <button data-tool="load" aria-label="读档" title="读档" onClick={()=>openMenu("load")}><span>读档</span></button>
          </>}
          <button
            data-tool="history"
            title={`历史 (${keys.log.toUpperCase()})`}
            aria-label="阅读历史"
            onClick={() => openMenu("history")}
          >
            <span>历史</span>
          </button>
          <button
            data-tool="auto" aria-label="自动" title={`自动 (${keys.auto.toUpperCase()})`}
            disabled={!!session.choices.length}
            className={autoOn ? "on" : undefined}
            aria-pressed={autoOn}
            onClick={(e) => {
              // don't park focus here: Space must keep advancing lines
              e.currentTarget.blur();
              dispatch({type:"toggleAuto"});
            }}
          >
            <span>自动</span>
          </button>
          <button
            data-tool="skip" aria-label="跳过" title={`跳过 (${keys.skip.toUpperCase()})`}
            disabled={!!session.choices.length}
            className={skipOn ? "on" : undefined}
            aria-pressed={skipOn}
            onClick={(e) => {
              e.currentTarget.blur();
              dispatch({type:"toggleSkip"});
            }}
          >
            <span>跳过</span>
          </button>
          <button
            data-tool="hide"
            title={`隐藏对话 (${keys.hide.toUpperCase()})`}
            aria-label="隐藏对话"
            disabled={!session.line}
            onClick={e => { e.currentTarget.blur(); dispatch({type:"toggleHide"}); }}
          >
            <span>隐藏</span>
          </button>
          {!wideStrip && <button data-tool="menu" aria-label="菜单" title="菜单 (Esc)"
            onClick={()=>openMenu()}><span>菜单</span></button>}
        </>}
      </ReadingToolbar>
      {menuEntry && <ReadingMenu entry={menuEntry} close={closeMenu} scenes={manifest.scripts.root} current={session.currentStop}
        save={slot=>dispatch({type:"save",slot})} load={blob=>dispatch({type:"restoreSave",blob})}
        quick={quick} settings={onSettings} exit={onExit} isFs={isFs} log={()=>openMenu("history")} />}
      {backlog && <HistoryPanel lines={backlog} current={visibleLine ? backlog[0] : undefined}
        points={session.points} settings={settings} close={closeMenu}
        onRewind={line=>dispatch({type:"rewind",index:session.log.indexOf(line)})} />}
      {interlude.current instanceof CalendarLayer && <span className="sr-only" role="status">{interlude.current.stamp}</span>}
      {calCard && <Calendar card={calCard} compact={!!session.line || !!session.choices.length}
        reduced={session.reduced} />}
      <div className="sr-only" aria-live="polite">
        {liveText}
      </div>
      {endCard && (
        <div
          className="endcard"
          role="status"
          onPointerDown={() => onExit()}
          title="点击返回标题"
        >
          <b>～ {endCard} ～</b>
        </div>
      )}
      {toast && !backlog && <div role="status" className="toast">{toast}</div>}
    </div>
  );
}

