// The native Range tests also run on HLS-only installs. Remux locally
// without re-encoding or creating files under public/.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const clips = new Map();
export function movieBytes(path) {
  if (existsSync("public"+path)) return readFileSync("public"+path);
  if (!clips.has(path)) {
    const dir=mkdtempSync(join(tmpdir(),"wa2-movie-"));
    try {
      const output=join(dir,basename(path));
      execFileSync(process.env.FFMPEG || "ffmpeg",["-loglevel","error","-i",
        "public"+path.slice(0,-4)+"/index.m3u8","-c","copy","-movflags","+faststart",output]);
      clips.set(path,readFileSync(output));
    } finally { rmSync(dir,{recursive:true}); }
  }
  return clips.get(path);
}

export async function useNativeMovies(page) {
  if (existsSync("public/assets/movies/mv010.mp4")) return;
  await page.route("**/data/manifest.json",async route=>{
    const response=await route.fetch();
    const json=await response.json();
    for (const key of ["ic010","ic080","ic090"])
      json.movies[key]=json.movies[key].replace("/index.m3u8",".mp4");
    await route.fulfill({response,json});
  });
}

export function serveMovie(route) {
  const path="/assets/movies/"+basename(new URL(route.request().url()).pathname);
  if (existsSync("public"+path)) return route.continue();
  const bytes=movieBytes(path);
  const start=Number(/bytes=(\d+)-/.exec(route.request().headers().range)?.[1]??0);
  return route.fulfill({status:206,contentType:"video/mp4",body:bytes.subarray(start),
    headers:{"Accept-Ranges":"bytes","Content-Range":`bytes ${start}-${bytes.length-1}/${bytes.length}`}});
}
