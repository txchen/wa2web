// The voice archive suffix identifies a performer even if a line hides its
// speaker or uses a nickname. Do not classify by the text.
export const performers = [
  [0,"春希"],[1,"和纱"],[2,"雪菜"],[3,"小春"],[4,"千晶"],[5,"麻理"],
  [10,"武也"],[11,"依绪"],[12,"亲志"],[15,"孝宏"],[16,"曜子"],[19,"朋"],[255,"其他"],
] as const;

const ids = new Set<number>(performers.map(([id])=>id));
export const isPerformer = (id:number) => ids.has(id);
export type VoiceMix = Partial<Record<number,number>>;
export function validMix(v:unknown):v is VoiceMix {
  return !!v && typeof v==="object" && !Array.isArray(v) && Object.entries(v).every(
    ([id,n])=>String(+id)===id && isPerformer(+id) && typeof n==="number" && n>=0 && n<=1);
}
