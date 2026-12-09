const test = require("node:test");
const assert = require("node:assert/strict");

function area(ring) {
  return ring.reduce((sum, [x,y], i) => {
    const [a,b] = ring[(i+1)%ring.length];
    return sum+(x*b-y*a)/2;
  },0);
}

test("grid stamps preserve letter counters, islands and y-up orientation", async () => {
  const {gridContours} = await import("../../labstudio/static/stamp-artwork.js");
  const rings=gridContours([[1,1,1,0,1],[1,0,1,0,0],[1,1,1,0,0]]);
  const positive=rings.filter(r=>area(r)>0), negative=rings.filter(r=>area(r)<0);
  assert.equal(positive.length,2);
  assert.equal(negative.length,1);
  assert.ok(Math.abs(rings.reduce((a,r)=>a+area(r),0)-9/25)<1e-10);
  const dot=positive.find(r=>r.every(([x])=>x>0));
  assert.ok(dot.every(([,y])=>y>0),"dot belongs at the upper right");
  assert.ok(rings.flat().every(([x,y])=>Math.abs(x)<=.5 && Math.abs(y)<=.3));
});

test("corner-touching filled cells remain independently extrudable", async () => {
  const {gridContours} = await import("../../labstudio/static/stamp-artwork.js");
  const diagonal=gridContours([[1,0],[0,1]]);
  assert.equal(diagonal.length,2);
  const vertices=diagonal.flat().map(point=>point.join(','));
  assert.equal(new Set(vertices).size,vertices.length);
  const almostClosed=gridContours([[0,1,1],[1,0,1],[1,1,1]]);
  assert.ok(almostClosed.every(ring=>new Set(ring.map(p=>p.join(','))).size===ring.length));
  assert.throws(()=>gridContours([[0,0],[0,0]]),/Draw a shape/);
});
