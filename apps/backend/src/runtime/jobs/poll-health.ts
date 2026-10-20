import type {PollHealth} from "@hou-ge/contracts";
export type {PollHealth} from "@hou-ge/contracts";

export function restorePollState(previous?:{feishu?:PollHealth;lastError?:string}):{
  feishu:PollHealth;lastError?:string
} {
  if(previous?.feishu)return {
    feishu:{...previous.feishu,status:"starting"},lastError:previous.lastError
  };
  // The old worker stored search failures in the generic field without an error timestamp.
  // Only migrate an identifiable read endpoint; retain other background errors separately.
  if(previous?.lastError?.startsWith("CLI exit=") &&
      previous.lastError.includes("/open-apis/im/v1/messages/search?")){
    return {feishu:{status:"starting",consecutiveFailures:1,lastError:previous.lastError}};
  }
  return {feishu:{status:"starting",consecutiveFailures:0},lastError:previous?.lastError};
}

export function pollFailed(health:PollHealth,error:string,at=new Date().toISOString()):PollHealth {
  return {...health,status:"error",consecutiveFailures:health.consecutiveFailures+1,
    lastError:error,lastErrorAt:at};
}

export function pollSucceeded(health:PollHealth,at=new Date().toISOString()):PollHealth {
  return {...health,status:"healthy",consecutiveFailures:0,lastSuccessAt:at,
    ...(health.consecutiveFailures>0 ? {recoveredAt:at} : {})};
}
