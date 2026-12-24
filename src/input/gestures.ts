import { useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from "react";
import type { GameAction } from "../core/actions";
import type { ReaderLine } from "../core/session";
import type { Choice as ReaderChoice } from "../core/runner";
import { getInputPrefs, swipeDirection } from "./input";

type Dispatch=(action:GameAction)=>void;
interface SurfaceInput {
  line:ReaderLine|null; choices:ReaderChoice[]; blocked:boolean; hidden:boolean;
  interruptible:boolean; dispatch:Dispatch;
}

export function useReadingGestures(surface:RefObject<HTMLDivElement>,body:RefObject<HTMLDivElement>,
    {line,choices,blocked,hidden,interruptible,dispatch}:SurfaceInput):HTMLAttributes<HTMLDivElement> {
  const onAdvance=()=>dispatch({type:"advance"});
  const onInterrupt=interruptible ? onAdvance : undefined;
  const lastAdvance=useRef<{x:number;y:number;at:number;fromOverlay?:boolean}|null>(null);
  const press = useRef<{ id: number; x: number; y: number; started:number; moved: boolean; canSwipe: boolean;
    line: ReaderLine | null; choices: ReaderChoice[]; interrupted:boolean } | null>(null);
  const cancelClick = useRef(false);
  useLayoutEffect(()=>{
    const viewport=window.visualViewport;
    let tap:{button:Element|null;width:number;height:number;scale:number;
      strip?:{id:number;x:number;y:number;started:number}}|undefined;
    const cancel=()=>{
      press.current=null;
      cancelClick.current=true;
    };
    // A deliberate keyboard action (e.g. opening and closing help)
    // separates two touches even when they occur at the same coordinates.
    const endCluster=()=>{lastAdvance.current=null;};
    const checkSize=()=>{
      if (tap && (tap.width!==innerWidth || tap.height!==innerHeight ||
          tap.scale!==(viewport?.scale??1))) cancel();
    };
    const resize=()=>{
      checkSize();
      surface.current?.toggleAttribute("data-zoomed",(viewport?.scale??1)>1.01);
    };
    // A second contact can land outside the reader (e.g. on the menu bar).
    // Invalidate the whole gesture even if the browser never starts a pinch.
    const controls=".stage > .topbar,.stage .reading-menu";
    const contact=(e:PointerEvent)=>{
      if (!e.isPrimary) {
        if (e.pointerType==="touch" && tap) cancel();
        return;
      }
      tap=undefined;
      if (e.pointerType!=="touch" || !(e.target instanceof Element) ||
          !e.target.closest(".reading-layer,"+controls)) return;
      cancelClick.current=false;
      tap={button:e.target.closest("button"),width:innerWidth,height:innerHeight,scale:viewport?.scale??1};
      if (tap.button?.closest(controls))
        tap.strip={id:e.pointerId,x:e.clientX,y:e.clientY,started:e.timeStamp};
    };
    // Both the strip and the menu sit outside the reading surface. Touch
    // capture can activate quick save after a hold or a drag off the button.
    const track=(e:PointerEvent)=>{
      if (e.type==="pointerup") checkSize();
      // Resuming, loading or rewinding can uncover a branch under the very
      // same finger. Record the release before the click removes the layer.
      if (e.type==="pointerup" && e.pointerType==="touch" && e.isPrimary &&
          e.target instanceof Element && e.target.closest(".stage :is(.menu-overlay,.save-overlay,.backlog-overlay)")) {
        lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp,fromOverlay:true};
      }
      const strip=tap?.strip;
      if (!strip || strip.id!==e.pointerId || cancelClick.current) return;
      if (e.type==="pointercancel" || e.timeStamp-strip.started>=600 ||
          Math.hypot(e.clientX-strip.x,e.clientY-strip.y)>10 ||
          !tap?.button?.contains(document.elementFromPoint(e.clientX,e.clientY))) cancel();
    };
    // Touch pointerup stays captured by the original element, but Chrome
    // hit-tests its click again after rotation. It may land on a different
    // branch or even outside the reading layer on a toolbar control.
    const guardClick=(e:MouseEvent)=>{
      if (!tap || !e.detail) return;
      checkSize();
      const button=e.target instanceof Element ? e.target.closest("button") : null;
      const reject=cancelClick.current || button!==tap.button;
      tap=undefined;
      if (!reject) return;
      e.preventDefault();
      e.stopPropagation();
    };
    resize();
    window.addEventListener("resize",resize);
    viewport?.addEventListener("resize",resize);
    window.addEventListener("pointerdown",contact,true);
    window.addEventListener("pointermove",track,true);
    window.addEventListener("pointerup",track,true);
    window.addEventListener("pointercancel",track,true);
    window.addEventListener("click",guardClick,true);
    window.addEventListener("keydown",endCluster,true);
    window.addEventListener("blur",cancel);
    // A lock screen / app switch need not send blur or pointercancel.
    // Never turn the release of an old contact into a new page or choice.
    document.addEventListener("visibilitychange",cancel);
    window.addEventListener("pagehide",cancel);
    return ()=>{
      window.removeEventListener("resize",resize);
      viewport?.removeEventListener("resize",resize);
      window.removeEventListener("pointerdown",contact,true);
      window.removeEventListener("pointermove",track,true);
      window.removeEventListener("pointerup",track,true);
      window.removeEventListener("pointercancel",track,true);
      window.removeEventListener("click",guardClick,true);
      window.removeEventListener("keydown",endCluster,true);
      window.removeEventListener("blur",cancel);
      document.removeEventListener("visibilitychange",cancel);
      window.removeEventListener("pagehide",cancel);
    };
  },[]);
  return {
    onContextMenu: e =>{
      if ((e.nativeEvent as PointerEvent).pointerType==="touch") {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onPointerDown: e => {
      cancelClick.current = false;
      if (!e.isPrimary || e.button !== 0 || blocked) {
        press.current = null;
        cancelClick.current = true;
        return;
      }
      const button=(e.target as Element).closest("button");
      const touch=e.pointerType==="touch";
      const last=lastAdvance.current;
      lastAdvance.current=null;
      // A repeated page tap can land on a choice that was not there on
      // the first tap. Guard only this contact cluster, not the whole list.
      if (touch && last && (last.fromOverlay || (choices.length && button)) && e.timeStamp-last.at<260 &&
          Math.hypot(e.clientX-last.x,e.clientY-last.y)<32) {
        lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp,fromOverlay:last.fromOverlay};
        press.current=null;
        cancelClick.current=true;
        e.preventDefault();
        return;
      }
      // Stop before the next auto/skip tick can invalidate this contact.
      // Its release must not also advance the newly paused passage.
      const interrupt=touch && !button && !choices.length && !hidden ? onInterrupt : undefined;
      interrupt?.();
      const el = body.current;
      press.current = {
        id: e.pointerId, x: e.clientX, y: e.clientY, started:e.timeStamp, moved: false, line, choices, interrupted:!!interrupt,
        canSwipe: !e.currentTarget.hasAttribute("data-zoomed") && !button &&
          !(el && el.contains(e.target as Node) && el.scrollHeight > el.clientHeight),
      };
    },
    onPointerMove: e => {
      const p = press.current;
      if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) p.moved = true;
    },
    onPointerCancel: () => { press.current = null; cancelClick.current = true; },
    onPointerUp: e => {
      const p = press.current;
      press.current = null;
      if (!p || p.id !== e.pointerId || blocked || p.line !== line || p.choices !== choices) {
        cancelClick.current = true;
        return;
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      cancelClick.current = p.moved || Math.hypot(dx, dy) > 10;
      // A stationary press must not commit a choice on release. Keep normal
      // mouse activation, accessible synthetic clicks and slow swipes intact.
      if (e.pointerType==="touch" && !cancelClick.current && e.timeStamp-p.started>=600) {
        cancelClick.current=true;
        return;
      }
      // A browser may suppress the first synthetic click after rotating or
      // swiping. Resolve the touch itself and consume any duplicate click.
      if (!cancelClick.current && e.pointerType === "touch" && !choices.length &&
        !(e.target as Element).closest("button")) {
        cancelClick.current = true;
        if (p.interrupted) return;
        lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp};
        onAdvance();
        return;
      }
      if (!line || choices.length || !p.canSwipe || hidden) return;
      const prefs = getInputPrefs();
      const dir = swipeDirection(dx, dy);
      if (!prefs.enabled || !dir) return;
      switch (prefs.swipe[dir]) {
        case "log": dispatch({type:"openPanel",panel:"history"}); break;
        case "hide": dispatch({type:"toggleHide"}); break;
        case "menu": dispatch({type:"openPanel",panel:"menu"}); break;
        case "advance": if (!p.interrupted) onAdvance(); break;
      }
    },
    onClickCapture: e => {
      if (blocked || (e.detail && cancelClick.current)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onClick: () => { if (!choices.length) onAdvance(); },
  };
}

export function choiceInput(group:RefObject<HTMLDivElement>,c:ReaderChoice,index:number,dispatch:Dispatch):HTMLAttributes<HTMLButtonElement> {
  return {
    onPointerMove: e => {
      if (index<0 || e.pointerType!=="mouse") return;
      // WebKit can synthesize a stationary mouse move over a
      // different row when the phone turns. A focused button
      // owns Enter, so keep focus and highlight in agreement.
      if (group.current?.contains(document.activeElement)) {
        if (e.movementX || e.movementY) e.currentTarget.focus({preventScroll:true});
      } else dispatch({type:"highlight",index});
    },
    onFocus: () => dispatch({type:"highlight",index}),
    onClick: e => { e.stopPropagation(); dispatch({type:"choose",value:c.value}); },
  };
}
