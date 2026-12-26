import { extraSeries } from "./extras.ts";
import type { SaveBlob } from "./save.ts";

const endings = [
  ["2025",20,"CC NORMAL END"],
  ["2322",22,"小春线 END"],
  ["2412",23,"千晶 TRUE END"],
  ["2413",24,"千晶 NORMAL END"],
  ["2517",25,"麻理线 END"],
  ["3024",30,"终章 NORMAL END"],
  ["3111",31,"和纱 TRUE END"],
  ["3211",33,"雪菜 TRUE END"],
  ["3909",32,"终章 · 浮气 END"],
  ["5004",10,extraSeries[0].title],
  ["5104",11,extraSeries[1].title],
] as const;

export function endCard(scene:string) {
  return scene.startsWith("5") ? "END" : endings.find(([id])=>id===scene)?.[2] ?? "END";
}

export function chapterOf(scene:string) {
  return scene.startsWith("1") ? "IC" : scene.startsWith("2") ? "CC" : scene.startsWith("3") ? "Coda" : "追加短篇";
}

type Decision = {save: Pick<SaveBlob,"scene"|"cursor"|"route">; picked:{value:number}[]};

// Match witnessed answers at the last route split, using stable script tokens.
// 2402 and 3023 resolve their final forks from earlier route registers.
function nearest<T extends Decision>(flag:number,nodes:readonly T[]) {
  const newest=[...nodes].reverse();
  const answered=(scene:string,token:number,pick?:number,match?:(g:number[])=>boolean)=>
    newest.find(({save,picked})=>save.scene===scene && save.route && !save.route.preview &&
      save.cursor?.token===token && picked.some(p=>!pick || p.value===pick) && (!match || match(save.route.g)));
  switch(flag) {
    // Scenes 2020–2023 can each divert the same pick to CC Normal.
    case 20: return answered("2019",1530,2,g=>!g[10] || !g[9] || g[12]!==1 || !g[8] || g[7]<5);
    case 22: return answered("2019",1530,1);
    case 23: return answered("2019",1497,1,g=>g[14]===1);
    case 24: return answered("2019",1497,1,g=>g[14]!==1);
    case 25: return answered("2503",129) ?? answered("2019",1497,2);
    case 30: return answered("3016",866,1,g=>!g[27]);
    case 31: return answered("3016",866,2,g=>!g[27]);
    case 33: return answered("3016",866,undefined,g=>!!g[27]);
    case 32: return answered("3904",389) ?? answered("3016",827,1);
  }
}

// Only profile flags are evidence of completion. A route can carry preview-only flags.
export function completion<T extends Decision>(flags:readonly number[],nodes:readonly T[] = []) {
  const items=endings.map(([scene,flag,name],i)=>{
    const reached=flags.includes(flag);
    return {chapter:chapterOf(scene),reached,title:reached ? name : "未达成 · 结局 #"+(i+1),
      decision:reached ? nearest(flag,nodes) : undefined};
  });
  const chapters=([
    {name:"IC",entry:"1001",subtitle:"Introductory Chapter"},
    {name:"CC",entry:"2001",subtitle:"Closing Chapter"},
    {name:"Coda",entry:"3001",subtitle:"Final Chapter"},
    {name:"追加短篇",entry:null,subtitle:"Extra Stories"},
  ] as const).map(({name,entry,subtitle})=>{
    const group=items.filter(item=>item.chapter===name);
    const count=group.filter(item=>item.reached).length;
    const preview=name==="Coda" && !flags.includes(21);
    const cleared=name==="IC" ? flags.includes(0) : name==="CC" ? flags.includes(21)||count>0 : count>0;
    return {name,entry,subtitle,count,total:group.length,preview,cleared};
  });
  return {items,chapters,count:items.filter(item=>item.reached).length};
}
