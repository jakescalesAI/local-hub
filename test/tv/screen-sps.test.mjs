// The TV's video header (tv-screen.mjs lowDelaySps): a computer's decoder told to hold no picture back.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lowDelaySps } from '../../tv-screen.mjs'

// The Fire TV's own header (1280x720, baseline), which says it may hold one picture back.
const TV = Buffer.from('00000001674200298d8d402802dd00f0884538', 'hex')

test('the TV\'s header comes out saying nothing is held back, once', () => {
  const out = lowDelaySps(TV)
  assert.equal(out.toString('hex'), '00000001674200298d8d402802dd00f08846e0')
  assert.ok(lowDelaySps(out).equals(out))
  // Three-byte start codes too.
  assert.equal(lowDelaySps(TV.subarray(1)).toString('hex'), '000001674200298d8d402802dd00f08846e0')
})

test('a header it can\'t read is left as it was', () => {
  for (const hex of ['0000000167420029', '00000001', '000000016764']) {
    const b = Buffer.from(hex, 'hex')
    assert.ok(lowDelaySps(b).equals(b))
  }
})

test('a big picture is given longer to arrive whole before it is sent', async () => {
  const { quietFor, nalCutter } = await import('../../tv-screen.mjs')
  assert.ok(quietFor(200) < quietFor(20_000) && quietFor(20_000) < quietFor(150_000))
  assert.ok(quietFor(150_000) >= 300)
  // The cutter says how much it holds.
  const got = []; const c = nalCutter(n => got.push(n))
  c.push(Buffer.from('000000016742', 'hex')); assert.equal(c.pending, 6); c.flush(); assert.equal(got.length, 1); assert.equal(c.pending, 0)
})
