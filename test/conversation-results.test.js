import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
function harness({ conversation = false, states = [], sessions } = {}) {
  let loaded, index = 0
  const slots = new Map(), definitions = new Map()
  const React = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), useState: v => [index < states.length ? states[index++] : v, () => {}], useEffect() {}, useRef: v => ({ current: v }) }
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load: x => { loaded = x } } } })
  const ctx = { slots: { inject: (_name, fn) => fn(), register: (opts, view) => slots.set(opts.key, view) }, sessions,
    uiConversation: conversation ? { events: { register: def => definitions.set(def.kind, def) } } : undefined,
    inject: (names, fn) => names.every(k => ctx[k]) && fn(ctx), effect(fn, name) { if (name !== 'lighthouse-style') fn() } }
  loaded.factory(() => React).apply(ctx)
  return { slots, definitions }
}
function tree(node) {
  if (node == null) return []
  if (Array.isArray(node)) return node.flatMap(tree)
  if (typeof node !== 'object') return [node]
  if (typeof node.type === 'function') return tree(node.type(node.props))
  return [node, ...tree(node.children)]
}
const words = nodes => nodes.filter(n => typeof n === 'string' || typeof n === 'number').join(' ')
const stamp = minute => `2026-12-01T00:0${minute}:00.000Z`
const monitor = { tool: 'get_monitor_data', data: { instanceId: 'lhins-sample', region: 'ap-seoul', startTime: stamp(0), endTime: stamp(5), period: 60, metrics: [
  { indicator: 'CPU利用率', unit: '%', dataMap: { [stamp(0)]: 0, [stamp(1)]: 6, [stamp(4)]: 2 }, missingPeriods: [{ start: stamp(2), end: stamp(3), points: 2 }] },
  { indicator: '公网入带宽', unit: 'Mbps', dataMap: {} }] } }
const result = meta => ({ phase: 'result', block: { meta } })
test('monitor view keeps zero and isolated samples, breaks gaps and shows peak time in UTC', () => {
  const view = harness().slots.get('lighthouse_get_monitor_data')
  const nodes = tree(view(result(monitor)))
  assert.equal(nodes.filter(n => n.type === 'svg').length, 1)
  assert.equal(nodes.filter(n => n.type === 'polyline').length, 1)
  assert.equal(nodes.filter(n => n.type === 'circle').length, 1)
  assert.match(words(nodes), /lhins-sample/)
  assert.match(words(nodes), /6\s*%/)
  assert.match(words(nodes), /00:01:00/)
  assert.match(words(nodes), /UTC/)
  assert.match(words(nodes), /缺失/)
  const empty = tree(harness({ states: [1] }).slots.get('lighthouse_get_monitor_data')(result(monitor)))
  assert.match(words(empty), /未取得监控点/)
  assert.equal(empty.some(n => n.type === 'svg'), false)
})
