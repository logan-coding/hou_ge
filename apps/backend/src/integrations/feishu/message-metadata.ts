type RawMessage=Record<string,unknown>&{message_id:string};

// Search shortcuts format times to minutes. Use one original message snapshot
// for both content and revision metadata; merging newer metadata with old search
// content would manufacture an incorrect revision.
export async function hydrateMessages(messages:unknown[],chatId:string,
  read:(ids:string[])=>Promise<unknown>,identity:"user"|"bot"="user"):Promise<RawMessage[]> {
  const ids=messages.map(message=>(message as {message_id?:unknown})?.message_id);
  if(ids.some(id=>typeof id!=="string" || !/^om_[A-Za-z0-9]+$/.test(id as string)))
    throw new Error("Invalid search message IDs; original metadata unavailable");
  const unique=[...new Set(ids as string[])];
  const originals=new Map<string,RawMessage>();
  for(let offset=0;offset<unique.length;offset+=50){
    const batch=unique.slice(offset,offset+50);
    const envelope=await read(batch) as {
      ok?:boolean;identity?:string;data?:{items?:RawMessage[]}
    };
    if(envelope?.ok!==true || envelope.identity!==identity || !Array.isArray(envelope.data?.items))
      throw new Error("Incomplete original message metadata response; cursor not advanced");
    const expected=new Set(batch);
    for(const message of envelope.data.items){
      if(!message || !expected.delete(message.message_id) || message.chat_id!==chatId)
        throw new Error("Mismatched original message metadata; cursor not advanced");
      const created=String(message.create_time??""),updated=String(message.update_time??"");
      if(!/^\d{13}$/.test(created) || !/^\d{13}$/.test(updated) ||
          Number(updated)<Number(created) || typeof message.deleted!=="boolean" ||
          (message.deleted!==true && typeof (message.body as {content?:unknown})?.content!=="string"))
        throw new Error("Missing precise message metadata/content; cursor not advanced");
      originals.set(message.message_id,{...message,__houGeMetadataVersion:1});
    }
    if(expected.size)throw new Error("Missing original message metadata; cursor not advanced");
  }
  return (ids as string[]).map(id=>originals.get(id)!);
}
