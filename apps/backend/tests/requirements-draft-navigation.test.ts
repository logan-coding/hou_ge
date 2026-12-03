import {test} from "node:test";
import assert from "node:assert/strict";
import {hasUnsavedRequirementChanges,toDraft,type Draft} from "../../web/src/features/requirements/editor.js";
import type {Requirement} from "../../../packages/contracts/src/requirements.js";

const emptyDraft:Draft={content:{},status:"todo",priority:"",dueOn:"",progress:"",blocker:""};
const base:Requirement={id:"1",content:{title:"原题",tags:["a"]},manualProtected:{},fieldSources:{},status:"todo",
 priority:null,dueOn:null,progress:"",blocker:"",progressUpdatedAt:null,completedAt:null,completedBy:null,
 version:1,createdAt:"",updatedAt:""};

test("new requirement drafts are only dirty when a field contains input",()=>{
 assert.equal(hasUnsavedRequirementChanges("create",emptyDraft,undefined,"",""),false);
 assert.equal(hasUnsavedRequirementChanges("create",{...emptyDraft,content:{title:"",tags:[]}},undefined,"",""),false);
 assert.equal(hasUnsavedRequirementChanges("create",{...emptyDraft,content:{title:"草稿"}},undefined,"",""),true);
 assert.equal(hasUnsavedRequirementChanges("create",{...emptyDraft,priority:"high"},undefined,"",""),true);
});

test("existing edits, appended material and input project are protected",()=>{
 const draft=toDraft(base);
 assert.equal(hasUnsavedRequirementChanges("detail",draft,base,"",""),false);
 assert.equal(hasUnsavedRequirementChanges("detail",{...draft,progress:"进展"},base,"",""),true);
 assert.equal(hasUnsavedRequirementChanges("detail",draft,base,"补充材料",""),true);
 assert.equal(hasUnsavedRequirementChanges("input",emptyDraft,undefined,"材料",""),true);
 assert.equal(hasUnsavedRequirementChanges("input",emptyDraft,undefined,"","项目"),true);
 assert.equal(hasUnsavedRequirementChanges("list",draft,base,"", ""),false);
});
