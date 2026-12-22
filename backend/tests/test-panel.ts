import assert from 'node:assert/strict';
import { db } from '../src/db.js';
const base=process.env.TEST_API_URL;
if (!base) throw new Error('Use the isolated test runner');
let n=0;
try {
  for (const count of [1,10,20]) {
    const results=await Promise.allSettled(Array.from({length:count},async (_,i)=>{
      const r=await fetch(base+'/api/enquiries',{method:'POST',headers:{'Content-Type':'application/json',Cookie:process.env.TEST_AUTH_COOKIE ?? ''},body:JSON.stringify({
        customer:'Panel fixture',mobile:'980000'+String(++n).padStart(4,'0'),city:'Test',serviceId:i%3+1,description:'Panel concurrency test',
      })});
      assert.equal(r.status,201);return await r.json() as {id:string;status:string};
    }));
    assert.ok(results.every(r=>r.status==='fulfilled'),JSON.stringify(results.filter(r=>r.status==='rejected')));
    for(const result of results) if(result.status==='fulfilled') {
      const assignments=await db.assignment.findMany({where:{enquiryId:result.value.id},select:{providerId:true}});
      assert.equal(assignments.length,result.value.status==='Registered'?3:0);
      assert.equal(new Set(assignments.map(a=>a.providerId)).size,assignments.length);
    }
  }
  assert.ok((await db.monthlyQuota.findMany()).every(q=>q.used<=10));
  console.log('Panel lead generation batches 1, 10 and 20 passed.');
} finally {await db.$disconnect();}
