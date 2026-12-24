import { readFileSync, readdirSync, statSync } from "node:fs";
import { maskName } from "../../src/core/mask";
import { assetScope, musicUrls, soundUrl, voiceUrl, type Manifest } from "../../src/core/media";
import {
  GameSession,
  defaultSessionSettings,
  type SceneData,
  type SessionPorts,
  type SessionSettings,
} from "../../src/core/session";
import type { Runner } from "../../src/core/runner";
import { weatherSheets } from "../../src/core/weather";
import { bgUrl, spriteUrl } from "../../src/output/io/manifest";

const read = (path: string) => readFileSync(`public/data/${path}`, "utf8");
export const manifest: Manifest = JSON.parse(read("manifest.json"));
const scenes = new Map<string, SceneData>();
export function loadScene(id: string) {
  let data = scenes.get(id);
  if (!data) {
    data = { id, txt: read(`scripts/root/${id}.txt`), program: JSON.parse(read(`scenario/${id}.json`)) };
    scenes.set(id, data);
  }
  return data;
}

let nonempty: Set<string> | undefined;
function assetIndex() {
  if (nonempty) return nonempty;
  const files = new Set<string>();
  for (const path of readdirSync("public/assets", { recursive: true, encoding: "utf8" })) {
    const stat = statSync(`public/assets/${path}`);
    if (stat.isFile() && stat.size > 0) files.add(`assets/${path.replace(/\\/g, "/")}`);
  }
  nonempty = files;
  return files;
}

export function session(ports: Partial<SessionPorts> = {}, settings: Partial<SessionSettings> = {}) {
  return new GameSession(
    { manifest, loadScene, returnSites: __RETURN_SITES__, now: () => "2026-01-01T00:00:00.000Z", ...ports },
    { ...defaultSessionSettings, ...settings },
  );
}

/** Drain one visible stop. Don't use skip or reduced motion: both suppress cues. */
export function advance(game: GameSession) {
  if (game.wait) {
    const wait = game.wait;
    const ms = wait.step.ms - wait.elapsed;
    if (!Number.isFinite(ms) || ms > 600_000) throw new Error(`Invalid wait: ${ms}`);
    game.tick(Math.max(0, ms));
    if (game.wait === wait) game.tick(0.001); // fractional 60 Hz deadline
    if (game.wait === wait) throw new Error(`Stuck wait at ${game.runner?.scene}/${game.runner?.idx}`);
  } else if (game.movie) game.dispatch({ type: "movieEnded" });
  else if (game.line) {
    if (game.reveal < game.line.textLen) game.dispatch({ type: "advance" });
    game.dispatch({ type: "advance" });
  } else throw new Error(`No action at ${game.runner?.scene}/${game.runner?.idx}`);
}

/** Stream live outputs instead of cloning a growing snapshot on each frame. */
export class Observations {
  readonly scenes = new Set<string>();
  readonly lines = new Set<string>();
  readonly paragraphs = new Set<string>();
  readonly speakers = new Set<string>();
  readonly visuals = new Set<string>();
  readonly interludes = new Set<string>();
  readonly flags = new Set<number>();
  readonly choices = new Set<string>();
  readonly locked = new Set<string>();
  readonly branches = new Set<string>();
  readonly movies = new Map<string, string>();
  readonly endings = new Map<string, string>();
  readonly assets = {
    bg: new Set<string>(),
    spr: new Set<string>(),
    bgm: new Set<string>(),
    se: new Set<string>(),
    voice: new Set<string>(),
    movie: new Set<string>(),
  };
  readonly audio = new Set<string>();
  exits = 0;

  private checkMedia(r: Runner, asset: (kind: "bg" | "spr", url: string | null, name: string) => void) {
    const pc = `${r.scene}/${r.idx}`;
    const scope = assetScope(manifest, r.scene);
    // Unresolved script cues would otherwise be silently omitted by playEvents.
    for (const cue of r.sounds) {
      if (
        (cue.ev === "voice" && !voiceUrl(cue.clip)) ||
        (cue.ev === "bgm" && !musicUrls(manifest, scope, Number(cue.track)).length) ||
        ((cue.ev === "se" || cue.ev === "seCh") && !soundUrl(manifest, scope, Number(cue.id)))
      ) {
        throw new Error(`${pc}: unresolved ${JSON.stringify(cue)}`);
      }
    }
    // Stage selects the first matching full-size plate, not every fallback spelling.
    const names = r.bg ? [r.bg, ...(r.bgStems ?? [])] : r.bgStems;
    if (names?.length) {
      let url = null;
      for (const name of names) {
        url = bgUrl(manifest, scope, name);
        if (url) break;
      }
      asset("bg", url, names.join("|"));
    }
    for (const [key, file] of Object.entries(r.sprites)) {
      if (key !== "__grp") asset("spr", spriteUrl(manifest, scope, file.replace(/\.tga$/i, "")), file);
    }
    if (r.tod !== null) this.visuals.add("lighting");
    if (r.camera.pan || r.camera.scale) this.visuals.add("camera");
    if (r.weather?.enabled) {
      this.visuals.add("weather");
      for (const name of weatherSheets(r.weather.kind)) asset("bg", bgUrl(manifest, scope, name), name);
    }
    for (const { name } of Object.values(r.layers)) {
      this.visuals.add("overlay");
      asset("bg", bgUrl(manifest, scope, name), name);
    }
    const mask = r.transition && maskName(r.transition.code);
    if (mask) asset("bg", bgUrl(manifest, scope, mask), mask);
  }

  create(flags: number[], onLine?: (pc: string, game: GameSession) => void) {
    const files = assetIndex();
    const asset = (kind: keyof typeof this.assets, url: string | null, name?: string) => {
      if (!url || !files.has(decodeURIComponent(url))) {
        throw new Error(`${game.runner?.scene}/${game.runner?.idx}: missing ${kind} ${url ?? name}`);
      }
      this.assets[kind].add(url);
    };
    const game: GameSession = session({
      flags: () => flags,
      unlock: (values) => {
        for (const value of values) if (!flags.includes(value)) this.flags.add(value);
      },
      sceneReady: ({ id }) => {
        this.scenes.add(id);
      },
      noteSelection: (_, save, choice) => {
        this.branches.add(`${save!.scene}/${save!.idx}/${choice.value}`);
      },
      exit: () => {
        this.exits++;
      },
      playback: {
        playBgm: (url, _, tail) => {
          asset("bgm", url);
          if (tail) asset("bgm", tail);
        },
        playVoice: (url) => asset("voice", url),
        playSe: (url, ch) => {
          this.audio.add(ch === undefined ? "one-shot" : "channel");
          asset("se", url);
        },
        prepareSe: (url) => asset("se", url),
        playTogether: (parts) => {
          for (const part of parts) asset("se", part.url);
        },
        stop() {},
        level() {},
      },
      changed: () => {
        const r = game.runner;
        if (!r) return;
        const pc = `${r.scene}/${r.idx}`;
        this.checkMedia(r, asset);
        if (game.choices.length) {
          this.choices.add(pc);
          const op = r.events[r.idx];
          if (op?.t !== "choice" || op.options.length !== game.rows.length)
            throw new Error(`Missing row at ${pc}`);
          for (const { choice } of game.rows) {
            if (!choice.text.trim()) throw new Error(`Blank option at ${pc}`);
            if (!game.choices.some((c) => c.value === choice.value)) this.locked.add(`${pc}/${choice.value}`);
          }
        }
        if (game.wait?.step.calendar || game.calendar) this.visuals.add("calendar");
        // A call goes from pending to active while its wait owns this same PC.
        const card = r.chapterCuesAt(r.idx).card;
        if (game.wait && card && !r.pendingInterlude) this.interludes.add(`${card.script}:${pc}`);
        if (game.movie) {
          const url = game.movie[game.movieIndex];
          asset("movie", url);
          this.movies.set(pc, url);
        }
        if (game.endCard) this.endings.set(r.scene, game.endCard);
        const line = game.line;
        if (line && !game.wait) {
          if (!line.text.trim() || line.speaker?.trim() === "") throw new Error(`Blank dialogue at ${pc}`);
          this.visuals.add(line.novel ? "novel" : "ADV");
          if (line.speaker) this.speakers.add(line.speaker);
          this.lines.add(pc);
          this.paragraphs.add(`${pc}/${line.paragraph}`);
          onLine?.(pc, game);
        }
      },
    });
    return game;
  }
}
