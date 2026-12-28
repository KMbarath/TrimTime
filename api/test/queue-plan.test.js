import test from "node:test";
import assert from "node:assert/strict";
import {project} from "../queue-plan.js";

const minute=60000;
const staff=["a","b"].map(id=>({id,opens:0,closes:180*minute,skills:["hair"]}));
const visit=()=>({service_ids:["hair"],service_minutes:20});
const waits=(rows,chairs,blocks=[],team=staff)=>project(rows,team,blocks,chairs,0).map(r=>r.estimated_wait_minutes);
test("chairs and staff limit parallel visits independently",()=>{
  assert.deepEqual(waits([visit(),visit(),visit()],2),[0,0,20]);
  assert.deepEqual(waits([visit(),visit()],1),[0,20]);
  assert.deepEqual(waits([visit(),visit()],2,[],staff.slice(0,1)),[0,20]);
  assert.deepEqual(waits([visit()],0),[null]);
});
test("breaks, skills, leave and preference constrain the projection",()=>{
  const breaks=[{barber:"a",start:0,end:15*minute},{barber:"b",start:0,end:200*minute}];
  assert.deepEqual(waits([visit(),{...visit(),preferred_barber_id:"b"},{...visit(),service_ids:["other"]}],2,breaks),[15,null,null]);
});
test("walk-ins can fit before a protected appointment",()=>{
  const blocks=[{appointment:"x",barber:"a",start:35*minute,end:60*minute,seat:true}];
  assert.deepEqual(waits([visit(),visit()],1,blocks,staff.slice(0,1)),[0,60]);
});
test("a linked appointment uses exactly one chair",()=>{
  const blocks=[{appointment:"x",barber:"a",start:0,end:20*minute,seat:true}];
  assert.deepEqual(waits([{...visit(),appointment_id:"x",assigned_barber_id:"a"},visit()],2,blocks),[0,0]);
});
test("extra service time delays affected visits",()=>{
  const active={...visit(),assigned_barber_id:"a",status:"serving",started_at:new Date(-5*minute)};
  assert.deepEqual(waits([active,visit()],1),[0,15]);
  assert.deepEqual(waits([{...active,service_minutes:35},visit()],1),[0,30]);
});
