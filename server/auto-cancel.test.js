const assert = require('assert');
const ac = require('./auto-cancel');
const now = Date.parse('2026-12-27T00:00:00Z');
// Immediate booking: exactly 24h after creation is due.
assert.equal(ac.isAutoCancelDue({status:'searching',created_at:'2026-12-26T00:00:00Z'}, now), true);
assert.equal(ac.isAutoCancelDue({status:'searching',created_at:'2026-12-26T00:00:01Z'}, now), false);
// Scheduled future pickup: deadline moves to pickup + 24h.
assert.equal(ac.isAutoCancelDue({status:'searching',created_at:'2026-12-20T00:00:00Z',scheduled_at:'2026-12-27T12:00:00Z'}, now), false);
assert.equal(ac.isAutoCancelDue({status:'searching',created_at:'2026-12-20T00:00:00Z',scheduled_at:'2026-12-26T00:00:00Z'}, now), true);
// Pickup window end is latest pickup moment.
assert.equal(ac.isAutoCancelDue({status:'searching',created_at:'2026-12-20T00:00:00Z',pickup_window_start:'2026-12-25T09:00:00Z',pickup_window_end:'2026-12-26T09:00:00Z'}, now), false);
// Accepted / assigned never auto-cancelled.
assert.equal(ac.isAutoCancelDue({status:'accepted',created_at:'2026-12-20T00:00:00Z'}, now), false);
assert.equal(ac.isAutoCancelDue({status:'searching',driver_phone:'90000012',created_at:'2026-12-20T00:00:00Z'}, now), false);
// Naive timestamp treated UTC.
assert.equal(ac.parseTime('2026-12-26 00:00:00'), Date.parse('2026-12-26T00:00:00Z'));
// Paid card flagged refund_needed; cash untouched.
assert.equal(ac.autoCancelPatch({payment_method:'Card',payment_status:'paid'}, now).payment_status, 'refund_needed');
assert.equal('payment_status' in ac.autoCancelPatch({payment_method:'Cash',payment_status:null}, now), false);
assert.equal(ac.autoCancelPatch({}, now).cancelled_by, 'system');
assert.equal(ac.autoCancelPatch({}, now).cancel_reason, 'No driver accepted within 24 hours');
// Sweep only cancels due rows and respects atomic guard returning [].
(async () => {
  const rows=[
    {id:1,status:'searching',created_at:'2026-12-25T00:00:00Z'},
    {id:2,status:'searching',created_at:'2026-12-26T12:00:00Z'},
    {id:3,status:'searching',created_at:'2026-12-25T00:00:00Z'},
  ];
  const cancelled=await ac.sweepExpiredOrders({
    listSearching: async()=>rows,
    cancelIfSearching: async(row)=> row.id===3 ? [] : [row],
  }, now);
  assert.deepEqual(cancelled,[1]);
  console.log('auto-cancel tests passed');
})().catch((e)=>{console.error(e);process.exit(1);});
