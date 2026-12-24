import { isPerformer } from "../../core/voiceMix.ts";

export function voiceIndex(roles?:Record<string,string>) {
  const banks: Record<string,string>={};
  for (const scope of ["ic","root"]) {
    const encoded=roles?.[scope];
    if (encoded) banks[scope]=atob(encoded);
  }
  return (url:string)=>{
    const match=/\/(ic|root)\/v(\d{5})\.ogg$/.exec(url);
    const role=match ? banks[match[1]]?.charCodeAt(+match[2]) : undefined;
    return role!==undefined && isPerformer(role) ? role : 255;
  };
}
