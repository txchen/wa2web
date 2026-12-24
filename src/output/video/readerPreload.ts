import { calendarFiles } from "../../core/calendar";
import type { Runner } from "../../core/runner";
import type { GameSession, SceneWait } from "../../core/session";
import type { SceneLibrary } from "../io/scenes";
import { assetScope, movieUrl, type Manifest } from "../io/manifest";
import { audio } from "../audio/audio";
import { preloadImage } from "./imageCache";
import { InterludeLayer } from "./interlude";
import { ChapterHandoff } from "./chapterHandoff";
import { MovieHandoff } from "./movieHandoff";
import { castAfterDialogue, frameAfterWait, nextCalendar, nextWipe, permitsPreload, permitsConstrainedPreload,
  upcomingImage, upcomingScene, voicedChapterExit, watchPreload } from "./lookahead";

/** Speculative transfers only. The session can run without these hints;
 * neither network readiness nor a cancelled hint can move its cursor. */
export function readerPreload(manifest:Manifest,library:SceneLibrary,setBuffering:(url:string|null)=>void,
    painted:()=>boolean) {
  const chapter=new ChapterHandoff(manifest,library);
  const movieHandoff=new MovieHandoff();
  let artworkHint:{controller:AbortController;url:string}|undefined;
  let logoHint:AbortController|undefined, timedSkyHint:AbortController|undefined;

  const warmArtwork=(url:string,priority:boolean)=>{
    if (artworkHint?.url===url && !artworkHint.controller.signal.aborted) return;
    artworkHint?.controller.abort();
    const controller=new AbortController();
    artworkHint=preloadImage(url,controller.signal,priority?"chapter":"speculative")
      ? {url,controller} : undefined;
  };

  function enter(id:string,restoring:boolean) {
    setBuffering(null);
    chapter.enter(id,restoring);
    movieHandoff.cancel();
    audio.cancelEffectPreloads();
    audio.cancelSongPreload();
    logoHint?.abort();
    artworkHint?.controller.abort();
  }

  function cancel() {
    movieHandoff.cancel();
    chapter.cancel();
    artworkHint?.controller.abort();
    logoHint?.abort();
    library.cancelPending();
  }

  function watchNetwork(session:GameSession) {
    const onChange=()=>{
      artworkHint?.controller.abort();
      // Chromium also signals minor changes to RTT on the same 3G link.
      // Keep the movie's transfer if it is still eligible.
      if (!session.movie || !permitsConstrainedPreload()) movieHandoff.cancel();
      if (!chapter.constrained) {
        // The timed sky starts before ChapterHandoff owns the next scene.
        if (logoHint!==timedSkyHint || !permitsConstrainedPreload())
          logoHint?.abort();
        library.cancelPending();
        chapter.cancel();
      }
      setBuffering(null);
    };
    return watchPreload(onChange,()=>setBuffering(null));
  }

  function buffered(session:GameSession,ready:boolean,remainingMs?:number) {
    const r=session.runner;
    if (!r || session.loading || !session.movie || session.movieIndex!==session.movie.length-1) return;
    if (!ready || session.skip || session.reduced || session.panel)
      movieHandoff.cancel();
    else void movieHandoff.prepare(manifest,r,true,remainingMs);
  }

  function duringWait(game:GameSession,runner:Runner,{step,pause,chapterPause}:SceneWait) {
    const canWarm=()=>!game.skip && !game.panel;
    const {ms,card}=step;
    const upcoming=runner.events[runner.idx];
    if (runner.scene==="1001" && upcoming?.t==="movie" && upcoming.id===1 && !game.skip) {
      if (permitsPreload(true))
        setBuffering(movieUrl(manifest,upcoming.id*10)?.split("|")[0]??null);
      else if (!game.reduced && canWarm() && step.ms>450)
        movieHandoff.prepareOpening(manifest,runner);
    }
    if (pause && !game.skip && !game.reduced && !game.panel)
      void movieHandoff.prepare(manifest,runner,false);
    let next=card!==undefined || pause ? upcomingScene(runner,true) : undefined;
    let shot=pause && !next && card===undefined && ms>=3000 && !game.reduced
      ? frameAfterWait(manifest,runner) : undefined;
    let cardDestination=card!==undefined ? next?.scene : undefined;
    let cardLabel=next && pause && card===undefined ? runner.chapterCard : undefined;
    return (visibleMs:number)=>{
      const limited=!game.reduced && permitsConstrainedPreload();
      // Let the current shot and its sound start first. Count visible
      // time only. A tap that skips this wait never starts a timer.
      if (shot && visibleMs>=(limited ? 1800 : 450) && ms-visibleMs>600 && canWarm() &&
          !game.reduced && (limited || permitsPreload()) && !audio.effectStarting) {
        chapter.nextShot(shot);
        shot=undefined;
      }
      // A new plate can halve the bandwidth just as the first audio
      // blocks start. Yield to the current cue, bounded by half the
      // shortest card so a stalled request cannot block incoming art.
      const waitingForCue=limited && card!==undefined &&
        visibleMs<5000 && audio.effectLoading(3);
      if (next && !waitingForCue && visibleMs>=(limited && card===undefined ? 0 : 200) &&
          canWarm() && (permitsPreload() || limited)) {
        chapter.prepare(next,game.reduced,card!==undefined ? "card" : "pause");
        next=undefined;
      }
      // A second tap can skip the entire logo. On 3G leave the first
      // half second to the small files both paths actually need.
      if (cardLabel!==undefined && !next && canWarm() && !game.reduced &&
          (permitsPreload() || (permitsConstrainedPreload() && (!chapterPause || visibleMs>=500)))) {
        if (!logoHint || logoHint.signal.aborted) {
          logoHint=new AbortController();
          void InterludeLayer.prepareCard(cardLabel,manifest,assetScope(manifest,runner.scene),logoHint.signal);
        }
        cardLabel=undefined;
      }
      // Once the actual card is on screen, use the quiet part of its
      // animation. Don't compete with the logo, plate or opening sound.
      if (cardDestination && !waitingForCue && visibleMs>=2500 && !game.skip && !game.reduced) {
        chapter.cast(cardDestination);
        cardDestination=undefined;
      }
    };
  }

  function calendar(session:GameSession,dateHint:ReturnType<typeof nextCalendar>) {
    if (!session.runner || !session.wait || session.skip || session.reduced || session.panel || session.loading ||
        (!permitsPreload() && !permitsConstrainedPreload())) return;
    if (!dateHint) return;
    const controller=new AbortController();
    const files=calendarFiles(session.runner.scene,dateHint==="weekday");
    // On 3G give the tiny type sheets first use of the connection. The
    // actual card claims the same transfers before this effect cleans up.
    if (!permitsPreload()) files.pop();
    for (const url of files) preloadImage(url,controller.signal,"chapter");
    return watchPreload(()=>controller.abort());
  }

  function voiceHint(session:GameSession,r:Runner) {
    const {line:visibleLine,sound:{voice0:voice}}=session;
    if (!voice || voice.loop || session.reduced || (!permitsConstrainedPreload() && !permitsPreload())) return;
    const dest=permitsConstrainedPreload() ? voicedChapterExit(r) : undefined;
    const cast=dest ? undefined : castAfterDialogue(manifest,r);
    if (!dest && !cast) return;
    let frame=0;
    const listen=()=>{
      if (session.runner!==r || session.line!==visibleLine || voice!==session.sound.voice0 ||
          session.loading || session.skip || session.panel || session.reduced ||
          (!permitsConstrainedPreload() && !(cast && permitsPreload())) ||
          !audio.voiceBusy()) return;
      const timing=audio.voiceWindow(voice.url);
      if (dest && timing && timing.remaining<7) return;
      if (!timing || timing.elapsed<.3 || cast && !audio.voicesReady(cast.voices) ||
          audio.effectStarting || !painted()) {
        frame=requestAnimationFrame(listen);
        return;
      }
      if (dest) chapter.voicedExit(dest);
      else if (cast) chapter.nextShot(cast.urls);
    };
    frame=requestAnimationFrame(listen);
    return ()=>cancelAnimationFrame(frame);
  }

  function skyHint(session:GameSession,r:Runner) {
    // In 1003 the last six seconds of subtitles already count as the
    // script's WAIT. Prepare just the sky, never the next chapter here.
    const visibleLine=session.line;
    if (r.pacing!=="hold" || !session.settings.timedDialogue || session.reduced || !upcomingScene(r)) return;
    const label=r.chapterCard;
    if (label===undefined || label<100 || !permitsConstrainedPreload()) return;
    let frame=0;
    const settle=()=>{
      if (session.line!==visibleLine || session.runner!==r || session.loading ||
          session.skip || session.panel || !permitsConstrainedPreload() || session.timedPaused || session.reduced) return;
      if (session.shownMs<900 || !painted()) {
        frame=requestAnimationFrame(settle);
        return;
      }
      if (logoHint && !logoHint.signal.aborted) return;
      const controller=new AbortController();
      logoHint=timedSkyHint=controller;
      void InterludeLayer.prepareCard(label,manifest,assetScope(manifest,r.scene),controller.signal);
    };
    frame=requestAnimationFrame(settle);
    return ()=>{
      cancelAnimationFrame(frame);
      // The following wait adopts this same controller on normal advance.
      if (session.line===visibleLine) timedSkyHint?.abort();
    };
  }

  function artHint(session:GameSession,r:Runner) {
    const visibleLine=session.line;
    const wipe=!session.reduced && nextWipe(manifest,r);
    const eligible=()=>permitsPreload() || !!wipe && permitsConstrainedPreload();
    if (!eligible()) return;
    const current=()=>!session.loading && !session.skip && !session.panel && session.line===visibleLine && session.runner===r && eligible();
    const url=wipe || upcomingImage(manifest,r);
    const scene=!wipe && upcomingScene(r);
    if (!url && !scene) return;
    let artTimer:number|undefined, sceneTimer:number|undefined;
    const hint=()=>{
      if (!url || !current() || !painted()) return;
      if (wipe && audio.effectStarting) {
        artTimer=window.setTimeout(hint,300);
        return;
      }
      warmArtwork(url,!!wipe);
    };
    // On a cold connection the current frame may take longer than the
    // entire delay. Start counting only after its textures are available.
    const settle=()=>{
      if (!current()) return;
      if (!painted()) { frame=requestAnimationFrame(settle); return; }
      if (url) artTimer=window.setTimeout(hint,600);
      if (scene) sceneTimer=window.setTimeout(()=>{
        if (current() && painted()) chapter.prepare(scene,session.reduced,"reading");
      },500);
    };
    let frame=requestAnimationFrame(settle);
    return ()=>{
      cancelAnimationFrame(frame);
      clearTimeout(artTimer);
      clearTimeout(sceneTimer);
    };
  }

  function reading(session:GameSession) {
    if (session.skip || session.panel) return cancel();
    if (session.loading) {
      artworkHint?.controller.abort();
      library.cancelPending();
      return;
    }
    const r=session.runner;
    if (!session.line || !r || session.hidden) return;
    const voice=voiceHint(session,r), sky=skyHint(session,r), art=artHint(session,r);
    // The stage can adopt an already-started transfer on normal advance.
    return ()=>{ voice?.(); sky?.(); art?.(); };
  }

  return {chapter,movieHandoff,enter,cancel,watchNetwork,buffered,duringWait,calendar,reading,
    releaseLogo:()=>logoHint?.abort()};
}
