import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import { db } from '../src/db.js';
import { allocate, transaction } from '../src/services/allocation.js';

const base = process.env.TEST_API_URL ?? 'http://127.0.0.1:5501';
const sockets: Socket[] = [];
const events = new Map<number, string[]>();
const admin: { enquiryId: string; status: string }[] = [];
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn: () => boolean) {
  for (let i=0;i<80;i++) { if(fn()) return; await delay(100); }
  throw new Error('Timed out waiting for event');
}
async function connect(id?: number) {
  const socket = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(socket);
  if (id) { events.set(id, []); socket.on('new-lead-assigned', e => events.get(id)!.push(e.enquiryId)); }
  else socket.on('enquiry-updated', e => admin.push(e));
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  if (id) await new Promise<void>((resolve,reject) => socket.emit('join-provider-room',id,(r: {ok:boolean})=>r.ok?resolve():reject(new Error('Join failed'))));
  else { socket.emit('join-admin-dashboard'); await delay(100); }
  return socket;
}
let serial = 0;
async function submit(serviceId: number) {
  const r = await fetch(base+'/api/enquiries', {method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({customer:'Socket test',mobile:'9900000'+String(++serial).padStart(4,'0'),city:'Test',serviceId,description:'Test'})});
  assert.equal(r.status,201); return await r.json() as {id:string;status:string};
}
try {
  for(let id=1;id<=8;id++) await connect(id);
  await connect();
  for(const service of [1,2,3]) {
    const e=await submit(service); assert.equal(e.status,'Registered');
    await waitFor(()=>admin.some(a=>a.enquiryId===e.id));
    await waitFor(()=>[...events.values()].filter(v=>v.includes(e.id)).length===3);
    const assigned=await db.assignment.findMany({where:{enquiryId:e.id},select:{providerId:true}});
    assert.deepEqual([...events].filter(([,v])=>v.includes(e.id)).map(([id])=>id).sort(),assigned.map(a=>a.providerId).sort());
    const mandatory=service===1?[1]:service===2?[5]:[1,4];
    for(const id of mandatory) assert.ok(assigned.some(a=>a.providerId===id));
  }
  await db.provider.update({where:{id:1},data:{active:false}});
  const pending=await submit(1); assert.equal(pending.status,'Pending');
  await waitFor(()=>admin.some(a=>a.enquiryId===pending.id && a.status==='Pending'));
  assert.ok([...events.values()].every(v=>!v.includes(pending.id)));
  await db.provider.update({where:{id:1},data:{active:true}});
  const toolsHeaders = { 'x-test-tools-key': process.env.TEST_TOOLS_KEY ?? '' };
  const retry = await fetch(base+'/api/test-tools/retry-pending',{method:'POST',headers:toolsHeaders}).then(r=>r.json()) as { registered:number };
  assert.equal(retry.registered,1);
  const repeat = await fetch(base+'/api/test-tools/retry-pending',{method:'POST',headers:toolsHeaders}).then(r=>r.json()) as { processed:number };
  assert.equal(repeat.processed,0);
  await waitFor(()=>admin.some(a=>a.enquiryId===pending.id && a.status==='Registered'));
  await waitFor(()=>[...events.values()].filter(v=>v.includes(pending.id)).length===3);
  const batch=await Promise.all(Array.from({length:8},()=>submit(2)));
  for(const e of batch) {
    const assignments=await db.assignment.findMany({where:{enquiryId:e.id}});
    assert.equal(assignments.length,e.status==='Registered'?3:0);
    assert.equal(new Set(assignments.map(a=>a.providerId)).size,assignments.length);
  }
  const quotas=await db.monthlyQuota.findMany(); assert.ok(quotas.every(q=>q.used<=10));
  sockets[0].disconnect();
  const later=await submit(3);
  await connect(1);
  const details=await fetch(base+'/api/providers/1/leads').then(r=>r.json()) as {items:unknown[]};
  assert.ok(Array.isArray(details.items));
  console.log('Socket routing, pending retry, concurrent allocation and reconnect checks passed.',later.status);
} finally { for(const s of sockets) s.disconnect(); await db.$disconnect(); }
