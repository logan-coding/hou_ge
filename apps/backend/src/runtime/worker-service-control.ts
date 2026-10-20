export interface WorkerSnapshot {
  lease: {dbPid:number; applicationName:string} | null;
  runtime: {
    pid?:number; ready?:boolean; heartbeat?:string; mode?:string; sendFeishu?:boolean;
    startedAt?:string; feishu?:{status?:string; lastSuccessAt?:string}
  } | null;
}
export interface ServiceProcess {pid?:number; state:string; lastExit?:string}
export interface ServiceAdapter {
  loaded():Promise<ServiceProcess | null>;
  database():Promise<WorkerSnapshot>;
  load():Promise<void>;
  unload():Promise<void>;
  alive(pid:number):boolean;
  sleep():Promise<void>;
  now():number;
}

export class WorkerServiceControl {
  constructor(private readonly host:ServiceAdapter, private readonly startupMs=90_000,
    private readonly shutdownMs=190_000) {}

  async start():Promise<ServiceProcess> {
    if (!await this.host.loaded()) {
      const snapshot=await this.host.database();
      if(snapshot.lease) throw new Error(`Database worker lease is already held (DB PID ${snapshot.lease.dbPid}). Inspect npm run worker:status and stop the existing foreground/container worker before starting this service.`);
      await this.host.load();
    }
    const deadline=this.host.now()+this.startupMs;
    do {
      const process=await this.host.loaded();
      if(process?.pid) {
        const snapshot=await this.host.database();
        const heartbeat=Date.parse(snapshot.runtime?.heartbeat ?? "");
        if(snapshot.lease?.applicationName===`hou-ge-worker:${process.pid}` &&
          snapshot.runtime?.pid===process.pid && snapshot.runtime.ready &&
          this.host.now()-heartbeat<90_000) return process;
      }
      await this.host.sleep();
    } while(this.host.now()<deadline);
    throw new Error("Worker did not become ready in time. The LaunchAgent remains registered and will retry; inspect npm run worker:status and npm run worker:logs, or use npm run worker:stop.");
  }

  async stop():Promise<void> {
    const prior=await this.host.loaded();
    await this.host.unload();
    const deadline=this.host.now()+this.shutdownMs;
    do {
      if((!prior?.pid || !this.host.alive(prior.pid)) && !await this.host.loaded()) {
        if(!prior?.pid) return;
        const snapshot=await this.host.database();
        if(snapshot.lease?.applicationName!==`hou-ge-worker:${prior.pid}`) return;
      }
      await this.host.sleep();
    } while(this.host.now()<deadline);
    throw new Error("Worker did not stop in time; no replacement was started. Inspect the process and logs.");
  }

  async restart():Promise<ServiceProcess> {
    await this.stop();
    return this.start();
  }
}
