// Smart home (smarthome.mjs): what each thing is, what asks first, and the plug protocols. Offline: Home Assistant and the
// home network are stubs, so no real device is ever touched.   node --test test/smart/
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSmart, kindOf, needsCard, haCall, fromHa, kasaEncrypt, kasaDecrypt, magicPacket, homeHost, normMac } from '../../smarthome.mjs'
import { cleanPlan } from '../../house.mjs'

const STATES = [
  { entity_id: 'cover.garage_door', state: 'closed', attributes: { friendly_name: 'Garage door', device_class: 'garage' } },
  { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
  { entity_id: 'switch.model_y_charge', state: 'off', attributes: { friendly_name: 'Model Y Charge' } },
  { entity_id: 'sensor.model_y_battery_level', state: '64', attributes: { friendly_name: 'Model Y Battery level', unit_of_measurement: '%' } },
  { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen' } },
  { entity_id: 'media_player.kitchen_echo', state: 'idle', attributes: { friendly_name: 'Kitchen Echo' } },
  { entity_id: 'sensor.outdoor_humidity', state: '40', attributes: { friendly_name: 'Outdoor humidity', unit_of_measurement: '%' } },
  { entity_id: 'climate.hall', state: 'heat', attributes: { friendly_name: 'Hall', temperature: 68, current_temperature: 66 } },
]

function rig({ haWrite = 'allow' } = {}) {
  const calls = [], net = []
  const confirms = new Map()
  const hub = async (p, init = {}) => {
    const b = init.body ? JSON.parse(init.body) : {}
    if (p.startsWith('/api/connections/confirm/')) { const step = confirms.get(p.split('/').pop()); confirms.delete(p.split('/').pop()); calls.push({ confirmed: b.allow }); return { status: 200, body: b.allow ? step() : { ok: true, allowed: false } } }
    if (b.action === 'list_states') return { status: 200, body: { data: JSON.stringify(STATES) } }
    if (b.action === 'get_state') { const s = STATES.find(x => x.entity_id === b.params.entity_id); return s ? { status: 200, body: { data: s } } : { status: 502, body: { error: 'not found' } } }
    if (b.action === 'call_service') {
      if (haWrite === 'ask') { const id = 'c'.repeat(32); confirms.set(id, () => (calls.push(b.params), { ok: true })); return { status: 428, body: { id, error: 'card' } } }
      calls.push(b.params); return { status: 200, body: { data: [] } }
    }
    return { status: 404, body: {} }
  }
  const relays = new Map()
  const io = {
    kasaSend: async (host, cmd) => { net.push({ host, cmd }); if (cmd.system.set_relay_state) relays.set(host, cmd.system.set_relay_state.state); return { system: { get_sysinfo: { relay_state: relays.get(host) ?? 0 } } } },
    shellyGen: async () => 2,
    shellyGet: async (host, p) => { net.push({ host, p }); return { output: false } },
    udpSend: async (buf, port, addr) => { net.push({ wol: buf.length, port, addr }) },
    reachable: async () => false,
    kasaDiscover: async () => [],
  }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'smart-')), 'smart.json')
  return { smart: createSmart({ file, hub, io }), calls, net }
}

test('what a Home Assistant entity is', () => {
  assert.equal(kindOf('cover.garage_door', { device_class: 'garage' }), 'garage')
  assert.equal(kindOf('cover.shed', { friendly_name: 'Garage side gate' }), 'garage')
  assert.equal(kindOf('cover.blinds', { device_class: 'shade' }), 'cover')
  assert.equal(kindOf('switch.wallbox_pulsar_pause_resume', {}), 'charger')
  assert.equal(kindOf('switch.model_y_charge', {}), 'charger')
  assert.equal(kindOf('media_player.kitchen_echo', {}), 'speaker')
  assert.equal(kindOf('sensor.model_y_battery_level', {}), 'car')
  assert.equal(kindOf('sensor.outdoor_humidity', {}), 'sensor')
  assert.equal(kindOf('weather.home', {}), '')
})

test('what asks first: turning on, opening, unlocking, charging, waking; a garage or a lock always', () => {
  for (const [k, a] of [['light', 'on'], ['switch', 'toggle'], ['charger', 'start'], ['computer', 'wake'], ['cover', 'open'], ['button', 'press'], ['scene', 'run'], ['garage', 'close'], ['lock', 'lock'], ['lock', 'unlock']]) assert.equal(needsCard(k, a), true, `${k} ${a}`)
  for (const [k, a] of [['light', 'off'], ['charger', 'stop'], ['cover', 'close'], ['media', 'pause']]) assert.equal(needsCard(k, a), false, `${k} ${a}`)
})

test('the Home Assistant action for each step, and nothing else', () => {
  assert.deepEqual(haCall('cover.garage_door', 'garage', 'open'), { domain: 'cover', service: 'open_cover', entity_id: 'cover.garage_door' })
  assert.deepEqual(haCall('lock.front_door', 'lock', 'unlock'), { domain: 'lock', service: 'unlock', entity_id: 'lock.front_door' })
  assert.deepEqual(haCall('switch.model_y_charge', 'charger', 'start'), { domain: 'switch', service: 'turn_on', entity_id: 'switch.model_y_charge' })
  assert.equal(haCall('climate.hall', 'climate', 'set', 70).temperature, 70)
  assert.equal(haCall('climate.hall', 'climate', 'set', 400), null)
  assert.equal(haCall('lock.front_door', 'lock', 'on'), null)
  assert.equal(haCall('light.kitchen', 'light', 'unlock'), null)
})

test('the list: controllable things and the car, sensors only when asked', async () => {
  const { smart } = rig()
  const { things, ha } = await smart.list()
  assert.equal(ha.connected, true)
  assert.deepEqual(things.map(t => t.id), ['ha:cover.garage_door', 'ha:lock.front_door', 'ha:switch.model_y_charge', 'ha:sensor.model_y_battery_level', 'ha:light.kitchen', 'ha:media_player.kitchen_echo', 'ha:climate.hall'])
  assert.equal(things.find(t => t.kind === 'charger').text, 'Not charging')
  assert.equal(things.find(t => t.kind === 'garage').text, 'Closed')
  assert.ok((await smart.list({ sensors: true })).things.some(t => t.id === 'ha:sensor.outdoor_humidity'))
  assert.equal(fromHa({ entity_id: 'bad id', state: 'on' }), null)
})

test('a garage door always waits for the card, and only Allow sends it', async () => {
  const { smart, calls } = rig()
  const out = await smart.act({ id: 'ha:cover.garage_door', action: 'open' })
  assert.ok(out.ask?.id && /Open Garage door\?/.test(out.ask.what))
  assert.equal(calls.length, 0)
  assert.deepEqual(await smart.confirm(out.ask.id, false), { ok: true, allowed: false })
  assert.equal(calls.length, 0)
  assert.equal(await smart.confirm(out.ask.id, true), null, 'one answer per card')
  const again = await smart.act({ id: 'ha:cover.garage_door', action: 'close' })
  assert.ok(again.ask, 'closing asks too')
  const done = await smart.confirm(again.ask.id, true)
  assert.equal(done.allowed, true)
  assert.deepEqual(calls, [{ domain: 'cover', service: 'close_cover', entity_id: 'cover.garage_door' }])
  await assert.rejects(smart.act({ id: 'ha:cover.garage_door', action: 'toggle' }), /Say which/)
  await assert.rejects(smart.act({ id: 'ha:lock.front_door', action: 'on' }), /lock or unlock/)
})

test('turning off needs no card from here; starting to charge does', async () => {
  const { smart, calls } = rig()
  assert.equal((await smart.act({ id: 'ha:light.kitchen', action: 'off' })).ok, true)
  assert.deepEqual(calls.pop(), { domain: 'light', service: 'turn_off', entity_id: 'light.kitchen' })
  const ch = await smart.act({ id: 'ha:switch.model_y_charge', action: 'start' })
  assert.match(ch.ask.what, /^Start charging Model Y Charge\?/)
  assert.equal(calls.length, 0)
})

test('Connections asking too: one card, and Allow on it answers both', async () => {
  const { smart, calls } = rig({ haWrite: 'ask' })
  const off = await smart.act({ id: 'ha:light.kitchen', action: 'off' })
  assert.ok(off.ask, 'the Connections ask becomes this card')
  assert.equal(calls.length, 0)
  await smart.confirm(off.ask.id, true)
  assert.deepEqual(calls.at(-1), { domain: 'light', service: 'turn_off', entity_id: 'light.kitchen' })
  const lock = await smart.act({ id: 'ha:lock.front_door', action: 'unlock' })
  await smart.confirm(lock.ask.id, true)
  assert.deepEqual(calls.at(-1), { domain: 'lock', service: 'unlock', entity_id: 'lock.front_door' })
})

test('Kasa, Shelly and Wake-on-LAN on the home network only', async () => {
  const { smart, net } = rig()
  assert.throws(() => smart.addDevice({ kind: 'kasa', host: '8.8.8.8' }), /home network/)
  assert.throws(() => smart.addDevice({ kind: 'wol' }), /MAC/)
  assert.throws(() => smart.addDevice({ kind: 'zwave', host: '192.168.1.2' }), /kind/)
  const plug = smart.addDevice({ kind: 'kasa', name: 'Lamp', host: '192.168.1.40' })
  const sh = smart.addDevice({ kind: 'shelly', name: 'Fan', host: 'shelly-fan.local' })
  const pc = smart.addDevice({ kind: 'wol', name: 'Desktop', host: '192.168.1.20', mac: '3C-22-FB-12-34-56' })
  assert.equal(pc.mac, '3c:22:fb:12:34:56')
  const { things } = await smart.list()
  assert.equal(things.find(t => t.id === `kasa:${plug.id}`).text, 'Off')
  assert.equal(things.find(t => t.id === `wol:${pc.id}`).text, 'Asleep or off')
  const on = await smart.act({ id: `kasa:${plug.id}`, action: 'on' })
  assert.ok(on.ask, 'turning a plug on asks')
  await smart.confirm(on.ask.id, true)
  assert.deepEqual(net.filter(n => n.cmd?.system?.set_relay_state).map(n => n.cmd.system.set_relay_state.state), [1])
  assert.equal((await smart.act({ id: `kasa:${plug.id}`, action: 'off' })).on, false)
  assert.equal((await smart.act({ id: `shelly:${sh.id}`, action: 'off' })).ok, true)
  assert.ok(net.some(n => n.p === '/rpc/Switch.Set?id=0&on=false'))
  const wake = await smart.act({ id: `wol:${pc.id}`, action: 'wake' })
  await smart.confirm(wake.ask.id, true)
  assert.deepEqual(net.filter(n => n.wol).map(n => [n.wol, n.port, n.addr]), [[102, 9, '192.168.1.255'], [102, 9, '255.255.255.255']])
  smart.removeDevice(plug.id)
  assert.equal(smart.addDevice({ kind: 'kasa', host: '10.0.0.5' }).host, '10.0.0.5')
  await assert.rejects(smart.act({ id: `kasa:${plug.id}`, action: 'off' }), /no device/)
})

test('the plug protocols', () => {
  const cmd = '{"system":{"get_sysinfo":{}}}'
  const tcp = kasaEncrypt(cmd)
  assert.equal(tcp.readUInt32BE(0), cmd.length)
  assert.equal(kasaDecrypt(tcp.subarray(4)), cmd)
  assert.equal(kasaDecrypt(kasaEncrypt(cmd, false)), cmd)
  assert.equal(tcp[4], cmd.charCodeAt(0) ^ 171)
  const pkt = magicPacket('aa:bb:cc:dd:ee:ff')
  assert.equal(pkt.length, 102)
  assert.ok(pkt.subarray(0, 6).every(b => b === 0xff))
  assert.equal(pkt.subarray(96).toString('hex'), 'aabbccddeeff')
  assert.equal(magicPacket('nope'), null)
  assert.equal(homeHost('192.168.1.300'), '')
  assert.equal(homeHost('172.32.0.1'), '')
  assert.equal(homeHost('evil.com'), '')
  assert.equal(homeHost('plug.local'), 'plug.local')
  assert.equal(normMac('AA-BB-CC-DD-EE-FF'), 'aa:bb:cc:dd:ee:ff')
})

test('House pins can point at a smart-home thing', () => {
  const p = cleanPlan({ pins: [
    { id: 'p1', kind: 'smart', target: 'ha:cover.garage_door', pos: [0, 0, 0] },
    { id: 'p2', kind: 'smart', target: 'kasa:kasa-1a2b3c', pos: [0, 0, 0] },
    { id: 'p3', kind: 'smart', target: 'zwave:x', pos: [0, 0, 0] },
  ] })
  assert.deepEqual(p.pins.map(x => x.target), ['ha:cover.garage_door', 'kasa:kasa-1a2b3c'])
})

test('Home Assistant on the network but not connected yet is found, and looked for only while it isn’t connected', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'smart-find-')), 'smart.json')
  let looked = 0, connected = false
  const hub = async p => {
    if (p === '/api/house/devices') return { status: 200, body: { devices: [{ ip: '192.168.4.50' }] } }
    if (p === '/api/connections/call') return connected ? { status: 200, body: { data: [] } } : { status: 404, body: { error: 'not connected' } }
    return { status: 404, body: {} }
  }
  const io = { findHa: async ips => { looked++; return ips.includes('192.168.4.50') ? 'http://192.168.4.50:8123' : '' } }
  const smart = createSmart({ file, hub, io })
  const off = await smart.list()
  assert.equal(off.ha.connected, false)
  assert.equal(off.ha.found, 'http://192.168.4.50:8123')
  await smart.list()
  assert.equal(looked, 1, 'looked once a minute at most')
  connected = true
  const on = await createSmart({ file, hub, io }).list()
  assert.equal(on.ha.found, undefined)
})
