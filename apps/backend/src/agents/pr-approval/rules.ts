import type { PrRef } from "@hou-ge/contracts";
import type { Pull, Review } from "../../integrations/github/client.js";
export function requestRefs(content: string): PrRef[] {
  return extractRefs(content);
}
export function extractRefs(content: string): PrRef[] {
  const found = new Map<string, PrRef>();
  for (const token of content.matchAll(/https?:\/\/[^\s<>"'`()\[\]，。！？；：（）【】、]+/gi)) {
    const candidate=token[0].replace(/[.,!?;:]+$/,"");
    // Do not accept a different PR produced by URL dot-segment normalization.
    const address=candidate.split(/[?#]/)[0];
    if(address.includes("%") || address.includes("\\") || /\/\.{1,2}(?:\/|$)/.test(address))continue;
    let url:URL;
    try{url=new URL(candidate);}catch{continue;}
    if(url.protocol!=="https:" || url.hostname!=="github.com" ||
        url.port || url.username || url.password)continue;
    const m=url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:\/(?:files|changes|commits|checks)(?:\/[0-9a-f]{7,64})?)?\/?$/i);
    if(!m || [m[1],m[2]].some(value=>[".",".."].includes(value)))continue;
    const number = Number(m[3]);
    if (!Number.isSafeInteger(number) || number <= 0) continue;
    const ref = { owner: m[1].toLowerCase(), repo: m[2].toLowerCase(), number };
    found.set(`${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase(), ref);
  }
  return [...found.values()];
}
export function allowed(ref: PrRef, repositories: string[] | null | undefined) {
  return !repositories?.length || repositories.some(
    value => value.toLowerCase() === `${ref.owner}/${ref.repo}`.toLowerCase());
}
export function currentApproval(reviews: Review[], login: string, sha: string): Review | undefined {
  const decisive = reviews.filter(r => r.user.login.toLowerCase() === login.toLowerCase()
    && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state))
    .sort((a,b) => b.id-a.id)[0];
  return decisive?.state === "APPROVED" && decisive.commit_id === sha ? decisive : undefined;
}
export function ineligible(pull: Pull, login: string): string | undefined {
  if (pull.merged) return "merged";
  if (pull.state !== "open") return "closed";
  if (pull.draft) return "draft";
  if (pull.user.login.toLowerCase() === login.toLowerCase()) return "self-authored";
  return undefined;
}
