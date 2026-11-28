// The Devices tab (devices.mjs): reading tailnets and putting each device together once. Offline.   node --test test/devices/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeDevices, parseTailscale, parseSwitchList, parseWireguard, parseZerotier, kindOf } from '../../devices.mjs'

const NOW = Date.parse('2026-11-26T12:00:00Z')
const status = {
  BackendState: 'Running',
  CurrentTailnet: { Name: 'quartzi.ai', MagicDNSSuffix: 'tail1.ts.net' },
  Self: { ID: 'n0', HostName: 'Jake', DNSName: 'jake.tail1.ts.net.', OS: 'windows', TailscaleIPs: ['100.100.1.1', 'fd7a:115c:a1e0::1'], Online: true },
  Peer: {
    a: { ID: 'n1', HostName: 'localhost', DNSName: 'jakes-iphone.tail1.ts.net.', OS: 'iOS', TailscaleIPs: ['100.68.254.43'], Online: true, CurAddr: '192.168.4.23:41641', Addrs: ['192.168.4.23:41641', '73.1.2.3:41641'], Relay: 'ord' },
    b: { ID: 'n2', HostName: 'quartzi-official', DNSName: 'quartzi-official.tail1.ts.net.', OS: 'linux', TailscaleIPs: ['100.75.232.105'], Online: false, LastSeen: '2026-11-13T05:05:27.1Z', Relay: 'mad' },
    c: { ID: 'n3', HostName: 'JakesLaptop', DNSName: 'jakeslaptop.tail1.ts.net.', OS: 'windows', TailscaleIPs: ['100.90.251.107'], Online: false, LastSeen: '2026-11-10T13:42:38.1Z' },
  },
}

test('a tailnet reads with its name, this computer and each peer', () => {
  const n = parseTailscale(status, 'https://controlplane.tailscale.com')
  assert.equal(n.kind, 'tailscale')
  assert.equal(n.name, 'quartzi.ai')
  assert.equal(n.self.ip, '100.100.1.1')
  assert.equal(n.peers.length, 3)
  const phone = n.peers.find(p => p.id === 'n1')
  assert.equal(phone.name, 'jakes-iphone', 'an iPhone calls itself localhost; its tailnet name is used instead')
  assert.deepEqual(phone.lan, ['192.168.4.23'], 'only home-network addresses count as where it is at home')
  assert.equal(phone.relay, 'direct')
  assert.equal(n.peers.find(p => p.id === 'n2').lastSeen, Date.parse('2026-11-13T05:05:27.1Z'))
  assert.equal(parseTailscale(status, 'https://hs.example.com').kind, 'headscale')
  assert.equal(parseTailscale(null), null)
})

test('every tailnet this computer is signed in to', () => {
  const list = parseSwitchList('ID    Tailnet     Account\ndbe8  quartzi.ai  jake@quartzi.ai*\n77aa  family.org  jake@family.org\n')
  assert.deepEqual(list, [{ id: 'dbe8', tailnet: 'quartzi.ai', account: 'jake@quartzi.ai', current: true }, { id: '77aa', tailnet: 'family.org', account: 'jake@family.org', current: false }])
  assert.deepEqual(parseSwitchList(''), [])
})

test('WireGuard and ZeroTier read from their own tools', () => {
  const now = 1_800_000_000_000
  const dump = `wg0\tPRIV\tPUBSELF\t51820\toff\nwg0\tPeerKeyA=\t(none)\t192.168.4.40:51820\t10.0.0.2/32\t${now / 1000 - 30}\t10\t20\toff\nwg0\tPeerKeyB=\t(none)\t(none)\t10.0.0.3/32\t0\t0\t0\toff`
  const [wg] = parseWireguard(dump, now)
  assert.equal(wg.name, 'wg0')
  assert.equal(wg.peers.length, 2)
  assert.equal(wg.peers[0].online, true)
  assert.deepEqual(wg.peers[0].lan, ['192.168.4.40'])
  assert.equal(wg.peers[1].online, false)
  assert.equal(parseZerotier([{ nwid: 'abcdef0123456789', name: 'lab', status: 'OK', assignedAddresses: ['10.147.17.5/24'] }])[0].name, 'lab')
  assert.deepEqual(parseZerotier(null), [])
})

test('one device shows once, with its tailnet and home addresses together', () => {
  const nets = [parseTailscale(status)]
  const lan = [
    { ip: '192.168.4.10', mac: '', name: 'This computer', kind: 'pc', here: true },
    { ip: '192.168.4.1', mac: 'aa:bb:cc:00:00:01', name: 'Router', kind: 'router' },
    { ip: '192.168.4.23', mac: '6a:bb:cc:00:00:23', name: '', kind: 'private' },
    { ip: '192.168.4.50', mac: 'aa:bb:cc:00:00:50', name: 'quartzi-official', kind: 'device' },
  ]
  const paired = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'iPhone', platform: 'ios', created: NOW - 86400e3, lastSeen: NOW - 60e3, lastAddress: '100.68.254.43' },
    { id: '22222222-2222-4222-8222-222222222222', name: 'Old tablet', platform: 'android', created: NOW - 9e9, lastSeen: NOW - 8e9 },
  ]
  const list = mergeDevices({ lan, nets, paired, now: NOW })
  const self = list.find(d => d.here)
  assert.equal(list[0], self, 'this computer comes first')
  assert.deepEqual(self.via.map(v => v.net).sort(), ['lan', 'tailscale'])
  const phone = list.find(d => d.keys.includes('ts:n1'))
  assert.deepEqual(phone.keys.sort(), ['lan:6a:bb:cc:00:00:23', 'pair:11111111-1111-4111-8111-111111111111', 'ts:n1'].sort(), 'tailnet peer + its home address + the paired phone')
  assert.equal(phone.kind, 'phone')
  assert.equal(phone.online, true)
  assert.equal(phone.paired, true)
  const server = list.find(d => d.keys.includes('ts:n2'))
  assert.ok(server.keys.includes('lan:aa:bb:cc:00:00:50'), 'same distinctive name on both')
  const laptop = list.find(d => d.keys.includes('ts:n3'))
  assert.equal(laptop.online, false)
  assert.equal(laptop.lastSeen, Date.parse('2026-11-10T13:42:38.1Z'))
  assert.equal(list.find(d => d.keys.includes('lan:aa:bb:cc:00:00:01')).kind, 'router')
  assert.equal(list.find(d => d.keys.includes('pair:22222222-2222-4222-8222-222222222222')).online, false)
  // Every entry lands in exactly one device.
  const all = list.flatMap(d => d.keys)
  assert.equal(all.length, new Set(all).size)
  assert.equal(all.length, 9)
})

test('names, joins, apart and forgotten devices are kept', () => {
  const nets = [parseTailscale(status)]
  const lan = [{ ip: '192.168.4.77', mac: 'aa:bb:cc:00:00:77', name: '', kind: 'device' }, { ip: '192.168.4.50', mac: 'aa:bb:cc:00:00:50', name: 'quartzi-official', kind: 'device' }]
  const store = {
    names: { 'ts:n3': 'Work laptop' },
    joins: [['ts:n3', 'lan:aa:bb:cc:00:00:77']],
    apart: ['lan:aa:bb:cc:00:00:50'],
    hidden: [],
    seen: { 'ts:n3': NOW - 3600e3 },
  }
  const list = mergeDevices({ lan, nets, store, now: NOW })
  const laptop = list.find(d => d.keys.includes('ts:n3'))
  assert.equal(laptop.name, 'Work laptop')
  assert.equal(laptop.named, true)
  assert.ok(laptop.keys.includes('lan:aa:bb:cc:00:00:77'), 'joined by hand')
  assert.equal(laptop.lastSeen, NOW, 'seen on the home network right now')
  assert.ok(!list.find(d => d.keys.includes('ts:n2')).keys.includes('lan:aa:bb:cc:00:00:50'), 'kept apart even with the same name')
  // Forgetting a home-network device hides it; a tailnet device is never hidden by forgetting.
  const hidden = mergeDevices({ lan, nets, store: { hidden: ['lan:aa:bb:cc:00:00:50', 'lan:aa:bb:cc:00:00:77'], apart: ['lan:aa:bb:cc:00:00:50'] }, now: NOW })
  assert.equal(hidden.find(d => d.keys.includes('lan:aa:bb:cc:00:00:50')).hidden, true)
  assert.equal(hidden.find(d => d.keys.includes('ts:n2')).hidden, false)
})

test('generic names never put two devices together', () => {
  const lan = [{ ip: '192.168.4.30', mac: 'aa:bb:cc:00:00:30', name: 'iPhone', kind: 'device' }]
  const paired = [{ id: '33333333-3333-4333-8333-333333333333', name: 'iPhone', platform: 'ios', lastSeen: 0 }]
  assert.equal(mergeDevices({ lan, paired, now: NOW }).length, 2)
})

test('what kind of device it is', () => {
  assert.equal(kindOf('iOS', 'jakes-ipad'), 'tablet')
  assert.equal(kindOf('android', 'pixel'), 'phone')
  assert.equal(kindOf('linux', 'quartzi-official'), 'server')
  assert.equal(kindOf('windows', 'JakesLaptop'), 'laptop')
  assert.equal(kindOf('', 'Fire TV'), 'tv')
  assert.equal(kindOf('', ''), 'device')
})
