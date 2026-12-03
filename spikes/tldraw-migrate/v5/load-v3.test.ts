// Loads the tldraw 3.15.6 fixtures in tldraw 5.6.2 and compares every record.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	type TLArrowShape,
	type TLShapeId,
	b64Vecs,
	createShapeId,
	createTLStore,
	defaultBindingUtils,
	defaultShapeUtils,
	getArrowInfo,
	getSnapshot,
	loadSnapshot,
	renderPlaintextFromRichText,
} from 'tldraw'
import { expect, test } from 'vitest'
import { makeEditor, makeStore } from './editor'

const FIXTURES = join(__dirname, '..', 'fixtures')
const OUT = join(__dirname, '..', 'out')
mkdirSync(OUT, { recursive: true })
const readJson = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'))
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const report: Record<string, unknown> = {}
const log = (k: string, v: unknown) => {
	report[k] = v
	console.log(k, JSON.stringify(v, null, 1))
}

function countByType(records: any[]) {
	const counts: Record<string, number> = {}
	for (const r of records) {
		const key = r.typeName === 'shape' ? `shape:${r.type}` : r.typeName
		counts[key] = (counts[key] ?? 0) + 1
	}
	return counts
}

function diffProps(before: any, after: any, editor: any) {
	const added: Record<string, unknown> = {}
	const removed: Record<string, unknown> = {}
	const changed: Record<string, unknown> = {}
	for (const k of Object.keys(before)) {
		if (!(k in after)) removed[k] = before[k]
		else if (!eq(before[k], after[k])) changed[k] = { before: before[k], after: after[k] }
	}
	for (const k of Object.keys(after)) if (!(k in before)) added[k] = after[k]
	// richText: same plain text?
	for (const k of ['richText']) {
		if (k in after && k in before && k in changed) {
			changed[k] = {
				...(changed[k] as object),
				samePlainText:
					renderPlaintextFromRichText(editor, before[k]) === renderPlaintextFromRichText(editor, after[k]),
			}
		}
	}
	// draw/highlight segments: decode path and compare with old points
	if (before.segments && after.segments) {
		changed.segments = before.segments.map((seg: any, i: number) => {
			const decoded = b64Vecs.decodePoints(after.segments[i].path)
			let maxErr = 0
			seg.points.forEach((p: any, j: number) => {
				const q = decoded[j]
				maxErr = Math.max(maxErr, Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs((p.z ?? 0.5) - (q.z ?? 0.5)))
			})
			return {
				type: [seg.type, after.segments[i].type],
				points: [seg.points.length, decoded.length],
				newKeys: Object.keys(after.segments[i]),
				maxAbsError: maxErr,
			}
		})
	}
	return { added, removed, changed }
}

function compareDocs(v3Store: Record<string, any>, v5Store: Record<string, any>, editor: any) {
	const shapes: Record<string, unknown> = {}
	const missing: string[] = []
	for (const [id, a] of Object.entries(v3Store)) {
		const b = v5Store[id]
		if (!b) {
			missing.push(id)
			continue
		}
		if (a.typeName !== 'shape') {
			if (!eq(a, b)) shapes[id] = { recordChanged: diffProps(a, b, editor) }
			continue
		}
		const base: Record<string, unknown> = {}
		for (const k of ['id', 'type', 'parentId', 'x', 'y', 'rotation', 'isLocked', 'opacity', 'meta', 'index']) {
			if (!eq(a[k], b[k])) base[k] = { before: a[k], after: b[k] }
		}
		const extraTop = Object.keys(b).filter((k) => !(k in a))
		shapes[`${id} (${a.type})`] = { base, extraTop, props: diffProps(a.props, b.props, editor) }
	}
	const extra = Object.keys(v5Store).filter((id) => !v3Store[id])
	return { shapes, missing, extra }
}

function childOrder(store: Record<string, any>) {
	const byParent: Record<string, string[]> = {}
	for (const r of Object.values(store)) {
		if (r.typeName !== 'shape') continue
		;(byParent[r.parentId] ??= []).push(r)
	}
	const order: Record<string, string[]> = {}
	for (const [p, kids] of Object.entries(byParent)) {
		order[p] = (kids as any[]).sort((x, y) => (x.index < y.index ? -1 : x.index > y.index ? 1 : 0)).map((k) => k.id)
	}
	return order
}

const v3Snapshot = readJson('v3-snapshot.json')
const v3StoreSnap = readJson('v3-store.json')
const v3Records = v3Snapshot.document.store as Record<string, any>
const id = (n: string) => createShapeId(n)

test('load v3 snapshot in v5', () => {
	log('v3 counts', countByType(Object.values(v3Records)))

	// A: loadSnapshot({document, session}) into a fresh editor
	const editor = makeEditor()
	let error: unknown = null
	try {
		loadSnapshot(editor.store, v3Snapshot)
	} catch (e) {
		error = String(e)
	}
	log('A loadSnapshot(editor.store, v3-snapshot) error', error)
	expect(error).toBeNull()

	const v5Doc = editor.store.getStoreSnapshot().store as Record<string, any>
	log('v5 counts', countByType(Object.values(v5Doc)))
	log('v5 schema sequences changed', Object.fromEntries(
		Object.entries(editor.store.schema.serialize().sequences).filter(([k, v]) => v3Snapshot.document.schema.sequences[k] !== v).map(([k, v]) => [k, [v3Snapshot.document.schema.sequences[k], v]])
	))

	const cmp = compareDocs(v3Records, v5Doc, editor)
	log('missing after load', cmp.missing)
	log('extra after load', cmp.extra)
	log('per-record diff', cmp.shapes)
	log('child order same', eq(childOrder(v3Records), childOrder(v5Doc)))

	// bindings
	const bindings = Object.values(v5Doc).filter((r) => r.typeName === 'binding')
	log('bindings', bindings.map((b) => ({ id: b.id, from: b.fromId, to: b.toId, terminal: b.props.terminal, same: eq(b, v3Records[b.id]) })))
	// frame / group children
	log('frame children', editor.getSortedChildIdsForParent(id('frame')))
	log('group children', editor.getSortedChildIdsForParent(id('group')))
	// custom shape
	log('harness-card', editor.getShape(id('card')))
	// assets
	log('assets', editor.getAssets())
	// pages and camera
	log('pages', editor.getPages().map((p) => ({ id: p.id, name: p.name, index: p.index })))
	log('page2 shapes', [...editor.getPageShapeIds('page:second' as any)])
	log('current page', editor.getCurrentPageId())
	log('camera (loadSnapshot default)', editor.getCamera())

	// camera with forceOverwriteSessionState
	const editorF = makeEditor()
	loadSnapshot(editorF.store, v3Snapshot, { forceOverwriteSessionState: true })
	log('camera (forceOverwriteSessionState)', editorF.getCamera())

	// arrow label
	const arrow = editor.getShape<TLArrowShape>(id('arrow-bound'))!
	log('arrow label plain text', renderPlaintextFromRichText(editor, arrow.props.richText))

	// move a bound geo shape; does the arrow follow?
	const startPage = () => {
		const info = getArrowInfo(editor, editor.getShape<TLArrowShape>(id('arrow-bound'))!)!
		const t = editor.getShapePageTransform(id('arrow-bound'))
		return { start: t.applyToPoint(info.start.point).toJson(), end: t.applyToPoint(info.end.point).toJson() }
	}
	const before = startPage()
	editor.updateShape({ id: id('rect'), type: 'geo', x: 100, y: 400 })
	const after = startPage()
	log('arrow terminals (page space) before/after moving rect down 300', { before, after })
	log('arrow bindings after move', editor.getBindingsFromShape(id('arrow-bound'), 'arrow').map((b) => [b.props.terminal, b.toId]))
	expect(after.start.y - before.start.y).toBeGreaterThan(200)

	// save in v5: custom shape migration versions are recorded
	const v5Snap = getSnapshot(editor.store)
	log('v5 saved harness-card sequence version', v5Snap.document.schema.sequences['com.tldraw.shape.harness-card'])
	writeFileSync(join(FIXTURES, 'v5-snapshot.json'), `${JSON.stringify(v5Snap, null, '\t')}\n`)

	// B: createTLStore({ snapshot }) with the store-only snapshot, then an editor on it
	let errorB: unknown = null
	let docB: Record<string, any> = {}
	try {
		const storeB = makeStore(v3StoreSnap)
		const editorB = makeEditor(storeB)
		docB = editorB.store.getStoreSnapshot().store as Record<string, any>
	} catch (e) {
		errorB = String(e)
	}
	log('B createTLStore({snapshot: v3-store}) error', errorB)
	// index keys can differ (FixIndexKeys adds random digits), so compare without index
	const strip = (s: Record<string, any>) =>
		Object.fromEntries(Object.entries(s).map(([k, r]) => [k, { ...r, index: undefined }]))
	const fresh = makeEditor()
	loadSnapshot(fresh.store, v3Snapshot)
	log('B doc equals A doc (ignoring index)', eq(strip(docB), strip(fresh.store.getStoreSnapshot().store as any)))

	// C: loadSnapshot with the store-only snapshot
	let errorC: unknown = null
	try {
		loadSnapshot(makeEditor().store, v3StoreSnap)
	} catch (e) {
		errorC = String(e)
	}
	log('C loadSnapshot(editor.store, v3-store) error', errorC)

	writeFileSync(join(OUT, 'report-v3-to-v5.json'), JSON.stringify(report, null, 1))
})

test('custom shape migrations run from older versions', () => {
	const results: Record<string, unknown> = {}
	for (const version of [0, 1]) {
		const snap = structuredClone(v3StoreSnap)
		snap.schema.sequences['com.tldraw.shape.harness-card'] = version
		const card = snap.store['shape:card']
		delete card.props.artifactId
		if (version === 0) delete card.props.title
		const editor = makeEditor(makeStore(snap))
		results[`from v${version}`] = editor.getShape(id('card'))!.props
	}
	log('harness-card migrated from old versions', results)
})

test('v5 without the custom shape util', () => {
	let error: unknown = null
	try {
		createTLStore({ shapeUtils: defaultShapeUtils, bindingUtils: defaultBindingUtils, snapshot: v3StoreSnap })
	} catch (e) {
		error = String(e)
	}
	log('load without harness-card util', error)
})

test('draw path encoding: large deltas', () => {
	const out: Record<string, unknown> = {}
	for (const dx of [100.37, 1500.37, 5000.37, 70000]) {
		const pts = [{ x: 0, y: 0, z: 0.5 }, { x: dx, y: 0, z: 0.5 }]
		const back = b64Vecs.decodePoints(b64Vecs.encodePoints(pts))
		out[`delta ${dx}`] = back[1].x
	}
	log('b64Vecs round trip of a 2-point segment', out)
})
