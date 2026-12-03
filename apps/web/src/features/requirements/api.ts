const pending=new Map<string,string>();
async function storageKey(operation:string) {
  if(!globalThis.crypto?.subtle)return undefined;
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(operation));
  return `hou-ge-pending-${Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")}`;
}
function requestKey() {
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("");
}
export async function requirementApi(token:string,path:string,method:"GET"|"POST"|"PATCH"="GET",body?:Record<string,unknown>) {
  const operation=`${method}:${path}:${JSON.stringify(body??{})}`;
  let payload=body,stored:string|undefined;
  if(method!=="GET") {
    stored=await storageKey(operation);
    let key=pending.get(operation);
    try {if(!key && stored)key=sessionStorage.getItem(stored)??undefined;} catch {}
    if(!key)key=requestKey();
    pending.set(operation,key);
    // Preserve only a digest and random key, never the material itself, across reloads.
    try {if(stored)sessionStorage.setItem(stored,key);} catch {}
    payload={...body,requestKey:key};
  }
  const clear=()=>{pending.delete(operation);try{if(stored)sessionStorage.removeItem(stored);}catch{}};
  const response=await fetch(`/api/${path}`,{method,headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    ...(method==="GET"?{}:{body:JSON.stringify(payload)})});
  const result=await response.json();
  if(!response.ok) {
    // A definite validation/conflict response requires a new request after the user fixes it.
    if(response.status>=400 && response.status<500)clear();
    throw new Error(response.status===401?"访问口令无效，请重新登录。":result.error??"请求失败");
  }
  clear();return result;
}
