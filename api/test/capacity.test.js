import test from "node:test";
import assert from "node:assert/strict";
import {capacity,checkJsonVisit} from "../capacity.js";

test("linked visits consume one chair and adjacent reservations do not overlap",()=>{
  const rows=[{key:"a",start:10,end:20},{key:"a",visit:"v",start:12,end:22},{key:"b",start:22,end:30}];
  assert.ok(capacity({chairCount:2},rows,null,null,1)(11,30));
  const last=capacity({chairCount:2,unavailableChairs:[2]},rows,null,null,1);
  assert.ok(last(1,10));
  assert.equal(last(9,11),false);
  assert.equal(last(21,22),false);
  assert.ok(last(30,40));
});
test("starting or extending a visit cannot consume another reservation's last seat",()=>{
  const now=Date.now(),scope={salonId:"s",branchId:"b"};
  const visit={...scope,id:"v",status:"serving",startedAt:now,serviceIds:["cut"]};
  const data={branches:[{id:"b",salonId:"s",chairCount:1}],services:[{id:"cut",duration:10}],visits:[visit],appointments:[{...scope,id:"a",startsAt:now+11*60000}]};
  checkJsonVisit(data,visit);
  visit.durationExtensionMinutes=5;
  assert.throws(()=>checkJsonVisit(data,visit),{status:409});
  data.appointments[0].branchId="other";
  checkJsonVisit(data,visit);
});
