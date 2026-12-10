const test = require("node:test");
const assert = require("node:assert/strict");

const helpers = import("../../labstudio/static/clone-receivers.js");
const catalog = {
  objects: [{key:"pawn", name:"Pawn", group:"Chess"}],
  designs: [{id:17, name:"Painted <knight>"}],
};

test("ordinary displays retain matching clones and the Crown pair starts with its chess side", async () => {
  const {receiverSetup, setupRequest} = await helpers;
  assert.deepEqual(setupRequest(receiverSetup({form:"rook"},catalog)), {});
  assert.deepEqual(setupRequest(receiverSetup({form:"crown-pair"},catalog)),
    {receiver_preset:"court", allocation:"balanced"});
});

test("receiver selection preserves design IDs, counts, and explicit filament preferences", async () => {
  const {setupRequest, receiverSetupForm, setupIssue} = await helpers;
  const setup = {mode:"custom", allocation:"complementary",
    rows:[{key:"form/pawn",count:8,tool:"2"},{key:"design/17",count:2,tool:""}]};
  assert.deepEqual(setupRequest(setup).receiver_set,
    [{form:"pawn",count:8,preferred_tool:2},{design_id:17,count:2}]);
  assert.deepEqual(setupRequest({...setup, allocation:"balanced"}).receiver_set,
    [{form:"pawn",count:8},{design_id:17,count:2}]);
  assert.equal(setupIssue(setup), "");
  assert.match(receiverSetupForm(setup,catalog,[{id:2,name:"Jade"}],false),
    /value="design\/17" selected>Painted &lt;knight&gt;/);
  assert.match(setupIssue({...setup, rows:[]}), /at least one/);
  assert.match(setupIssue({...setup, rows:[{key:"form/pawn",count:null}]}), /quantity/);
  assert.match(setupIssue({...setup, rows:[...setup.rows,{key:"form/pawn",count:24}]}), /32 receivers/);
});

test("mixed material balances follow each scheduled destination and preserve leftover chute volume", async () => {
  const {receiverLedger} = await helpers;
  const plan = {
    receivers:[{capacity:25},{capacity:70}],
    events:[{volume:40,shares:[0,40]},{volume:70,shares:[25,30]}],
  };
  const ledger = receiverLedger(plan,2,true);
  assert.deepEqual(ledger.map(e=>e.take),[40,55]);
  assert.deepEqual(ledger.map(e=>e.left),[0,15]);
  assert.deepEqual(ledger.map(e=>e.fresh),[0,0]);
});

test("top-up goes to the last positive change and remains distinct from reclaimed shares", async () => {
  const {receiverLedger} = await helpers;
  const plan = {receivers:[{capacity:45},{capacity:50}],
    events:[{volume:20,shares:[20,0]},{volume:40,shares:[5,35]},{volume:0,shares:[0,0]}]};
  assert.deepEqual(receiverLedger(plan,2,false).map(e=>e.fresh),[0,0,0]);
  const ledger = receiverLedger(plan,2,true);
  assert.deepEqual(ledger.map(e=>e.fresh),[0,35,0]);
  assert.deepEqual(ledger.map(e=>e.take),[20,40,0]);
  assert.deepEqual(receiverLedger({capacity:10,events:[{volume:14},{volume:9}]},2,false)
    .map(e=>[e.shares,e.left]), [[[7,7],0],[[3,3],3]]);
});
