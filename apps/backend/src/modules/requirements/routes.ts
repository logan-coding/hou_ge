import type {FastifyInstance} from "fastify";
import type {Pool} from "pg";
import type {AppConfig} from "../../config/load.js";
import {z} from "zod";
import {id,uuid,createSchema,patchSchema,completionSchema,inputSchema,retrySchema,analysisRequestSchema,resolveSchema} from "./rules/schema.js";
import {createRequirement,editRequirement,changeCompletion} from "./commands/ledger.js";
import {submitInput,retryInput,requestAnalysis} from "./commands/inputs.js";
import {resolveProposal} from "./commands/proposals.js";
import {listSchema,listRequirements,getRequirement,getInput,getRun,listInputs,inputListSchema,listProposals,proposalListSchema} from "./queries/ledger.js";
import {historySchema,requirementHistory} from "./queries/history.js";

export function registerRequirementRoutes(app:FastifyInstance,pool:Pool,current:()=>AppConfig) {
  const paramsId=z.object({id}).strict(),paramsUuid=z.object({id:uuid}).strict();
  app.get("/api/requirements",async req=>listRequirements(pool,listSchema.parse(req.query)));
  app.post("/api/requirements",async (req,reply)=>{
    const config=current();return reply.code(201).send(await createRequirement(pool,createSchema.parse(req.body),config.runtime.myName,!!config.model?.enabled));
  });
  app.get("/api/requirements/:id",async req=>getRequirement(pool,paramsId.parse(req.params).id));
  app.get("/api/requirements/:id/history",async req=>requirementHistory(pool,paramsId.parse(req.params).id,historySchema.parse(req.query)));
  app.patch("/api/requirements/:id",async req=>{
    const config=current();return editRequirement(pool,paramsId.parse(req.params).id,patchSchema.parse(req.body),config.runtime.myName,!!config.model?.enabled);
  });
  for(const command of ["complete","reopen"] as const)app.post(`/api/requirements/:id/${command}`,async req=>
    changeCompletion(pool,paramsId.parse(req.params).id,command,completionSchema.parse(req.body),current().runtime.myName));
  app.post("/api/requirements/:id/analyses",async(req,reply)=>reply.code(202).send(
    await requestAnalysis(pool,paramsId.parse(req.params).id,analysisRequestSchema.parse(req.body),!!current().model?.enabled)));
  app.get("/api/requirement-inputs",async req=>listInputs(pool,inputListSchema.parse(req.query)));
  app.post("/api/requirement-inputs",{bodyLimit:90_000},async(req,reply)=>{
    const text=(req.body as {text?:unknown}|undefined)?.text;
    if(typeof text==="string" && Array.from(text).length>20000)return reply.code(413).send({error:"材料超过 20,000 字符，请分批提交"});
    return reply.code(202).send(await submitInput(pool,inputSchema.parse(req.body),!!current().model?.enabled));
  });
  app.get("/api/requirement-inputs/:id",async req=>getInput(pool,paramsUuid.parse(req.params).id));
  app.post("/api/requirement-inputs/:id/retry",async(req,reply)=>reply.code(202).send(
    await retryInput(pool,paramsUuid.parse(req.params).id,retrySchema.parse(req.body),!!current().model?.enabled)));
  app.get("/api/requirement-runs/:id",async req=>getRun(pool,paramsUuid.parse(req.params).id));
  app.get("/api/requirement-proposals",async req=>listProposals(pool,proposalListSchema.parse(req.query)));
  app.post("/api/requirement-proposals/:id/resolve",async req=>resolveProposal(pool,paramsUuid.parse(req.params).id,
    resolveSchema.parse(req.body),current().runtime.myName,!!current().model?.enabled));
}
