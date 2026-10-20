import {setTimeout as delay} from "node:timers/promises";

export class CliError extends Error {
  constructor(message:string,readonly exitCode:number|null,
    readonly category?:string,readonly subtype?:string) {
    super(message);
    this.name="CliError";
  }
}

// Only call for message reads. Transport failures on writes can have an unknown outcome.
export async function retryMessageRead<T>(read:()=>Promise<T>,
  wait:(ms:number)=>Promise<unknown>=delay):Promise<T> {
  const delays=[1000,3000,7000];
  for(let attempt=0;;attempt++){
    try { return await read(); }
    catch(error){
      if(!(error instanceof CliError) || error.exitCode!==4 ||
          error.category!=="network" || error.subtype!=="transport" || attempt>=delays.length) throw error;
      await wait(delays[attempt]+Math.floor(Math.random()*251));
    }
  }
}
