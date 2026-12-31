import test from "node:test";
import assert from "node:assert/strict";
import {waitingEstimate} from "../scheduling.js";

const service = {id:"cut",durationMinutes:30};
const salon = "salon";

function visit(id, status, createdAt, extra={}) {
  return {
    id,salonId:salon,status,createdAt,serviceIds:[service.id],
    serviceSnapshot:[service],...extra,
  };
}

test("live wait projection uses free barber capacity instead of dividing all work",()=>{
  const now=Date.now();
  const serving=visit("serving","serving",new Date(now-4*60000).toISOString(),{
    assignedBarberId:"barber-1",
    startedAt:new Date(now-4*60000).toISOString(),
    serviceSnapshot:[{...service,durationMinutes:45}],
  });
  const mine=visit("mine","checked_in",new Date(now).toISOString());
  const data={
    services:[service],
    barbers:[{id:"barber-1",salonId:salon,active:true},{id:"barber-2",salonId:salon,active:true}],
    visits:[serving,mine],
  };

  assert.equal(waitingEstimate(data,mine),0);
  data.barbers=data.barbers.slice(0,1);
  assert.equal(waitingEstimate(data,mine),41);
});

test("live wait projection adds queued work to the earliest available barber",()=>{
  const now=Date.now();
  const serving=visit("serving","serving",new Date(now-4*60000).toISOString(),{
    assignedBarberId:"barber-1",
    startedAt:new Date(now-4*60000).toISOString(),
    serviceSnapshot:[{...service,durationMinutes:45}],
  });
  const ahead=visit("ahead","checked_in",new Date(now-2*60000).toISOString(),{
    serviceSnapshot:[{...service,durationMinutes:20}],
  });
  const mine=visit("mine","checked_in",new Date(now).toISOString());
  const data={
    services:[service],
    barbers:[{id:"barber-1",salonId:salon,active:true},{id:"barber-2",salonId:salon,active:true}],
    visits:[serving,ahead,mine],
  };

  assert.equal(waitingEstimate(data,mine),20);
});

test("live wait projection excludes barbers on leave and break",()=>{
  const now=Date.now();
  const serving=visit("serving","serving",new Date(now-5*60000).toISOString(),{
    assignedBarberId:"barber-1",
    startedAt:new Date(now-5*60000).toISOString(),
    serviceSnapshot:[{...service,durationMinutes:55}],
  });
  const mine=visit("mine","checked_in",new Date(now).toISOString());
  const data={
    services:[service],
    barbers:[
      {id:"barber-1",salonId:salon,active:true},
      {id:"barber-2",salonId:salon,active:true,
        leaves:[{start:new Date(now-60000).toISOString(),end:new Date(now+60*60000).toISOString()}]},
    ],
    visits:[serving,mine],
  };

  assert.equal(waitingEstimate(data,mine,now),50);
  data.barbers[1].leaves=[];
  data.barberBreaks=[{
    barberId:"barber-2",startsAt:new Date(now-60000).toISOString(),
    endsAt:new Date(now+60*60000).toISOString(),
  }];
  assert.equal(waitingEstimate(data,mine,now),50);
});

test("live wait estimates reserve a future appointment from the start",()=>{
  const now=Date.now();
  const customers=Array.from({length:7},(_,index)=>
    visit(`walk-in-${index+1}`,"checked_in",new Date(now+index).toISOString(),{
      branchId:"branch",
    }));
  const data={
    services:[service],
    barbers:[{id:"barber-1",salonId:salon,branchId:"branch",active:true}],
    appointments:[{
      id:"appointment",salonId:salon,branchId:"branch",barberId:"barber-1",
      status:"requested",serviceIds:[service.id],serviceSnapshot:[service],
      startAt:new Date(now+120*60000).toISOString(),
      endsAt:new Date(now+150*60000).toISOString(),
    }],
    visits:customers,
  };

  assert.deepEqual(customers.map((customer)=>waitingEstimate(data,customer,now)),
    [0,30,60,90,150,180,210]);
});
