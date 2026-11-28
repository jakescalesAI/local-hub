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
