// Builds a made-up canvas document in tldraw 3.15.6 and writes it to ../fixtures/.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	AssetRecordType,
	PageRecordType,
	type TLArrowBinding,
	type TLAssetId,
	type TLShapeId,
	createShapeId,
	getSnapshot,
	toRichText,
} from 'tldraw'
import { expect, test } from 'vitest'
import { makeEditor } from './editor'

const FIXTURES = join(__dirname, '..', 'fixtures')
const id = (name: string) => createShapeId(name)

// 1x1 PNG, made up for the spike.
const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function strokePoints(n: number, ox: number, oy: number) {
	// irregular floats, to see if precision survives
	return Array.from({ length: n }, (_, i) => ({
		x: ox + i * 7.3125 + Math.sin(i) * 3.217,
		y: oy + Math.cos(i * 0.7) * 11.4567,
		z: 0.5,
	}))
}

test('build v3 document', () => {
	const editor = makeEditor()
	const page1 = editor.getCurrentPageId()
	editor.renamePage(page1, 'Planning board')

	editor.createShapes([
		{
			id: id('rect'),
			type: 'geo',
			x: 100,
			y: 100,
			meta: { harnessTag: 'start-node' },
			props: {
				geo: 'rectangle',
				w: 200,
				h: 120,
				color: 'blue',
				fill: 'solid',
				dash: 'dashed',
				url: 'https://example.com/spec',
				richText: toRichText('Collect ideas'),
			},
		},
		{
			id: id('ellipse'),
			type: 'geo',
			x: 600,
			y: 120,
			rotation: 0.2,
			props: {
				geo: 'ellipse',
				w: 180,
				h: 140,
				color: 'green',
				fill: 'semi',
				labelColor: 'red',
				align: 'start',
				verticalAlign: 'end',
				richText: toRichText('Ship it'),
			},
		},
		{
			id: id('text'),
			type: 'text',
			x: 100,
			y: 320,
			props: {
				richText: toRichText('Fixed width text\nsecond line'),
				size: 'l',
				color: 'violet',
				font: 'serif',
				textAlign: 'middle',
				autoSize: false,
				w: 260,
			},
		},
		{
			id: id('note'),
			type: 'note',
			x: 900,
			y: 100,
			props: { richText: toRichText('Remember the deadline'), color: 'yellow', size: 's' },
		},
		{
			id: id('note-shrunk'),
			type: 'note',
			x: 900,
			y: 360,
			props: {
				richText: toRichText('A long note that was shrunk to fit'),
				color: 'orange',
				fontSizeAdjustment: 14,
			},
		},
		{
			id: id('line'),
			type: 'line',
			x: 100,
			y: 500,
			props: {
				color: 'grey',
				spline: 'cubic',
				points: {
					a1: { id: 'a1', index: 'a1' as any, x: 0, y: 0 },
					a2: { id: 'a2', index: 'a2' as any, x: 80.5, y: 40.25 },
					a3: { id: 'a3', index: 'a3' as any, x: 160, y: 0 },
				},
			},
		},
		{
			id: id('draw'),
			type: 'draw',
			x: 320,
			y: 500,
			props: {
				color: 'black',
				size: 'm',
				isComplete: true,
				segments: [
					{ type: 'free', points: strokePoints(12, 0, 0) },
					{ type: 'straight', points: [{ x: 90, y: 5, z: 0.5 }, { x: 130.75, y: 30.125, z: 0.5 }] },
				],
			},
		},
		{
			// long stroke (400 points) plus a long straight segment, to see if float16 deltas drift
			id: id('draw-long'),
			type: 'draw',
			x: 320,
			y: 620,
			props: {
				color: 'blue',
				isComplete: true,
				segments: [
					{ type: 'free', points: strokePoints(400, 0, 0) },
					{ type: 'straight', points: [{ x: 0, y: 0, z: 0.5 }, { x: 1500.37, y: 333.33, z: 0.5 }] },
				],
			},
		},
		{
			id: id('highlight'),
			type: 'highlight',
			x: 520,
			y: 500,
			props: { color: 'light-green', isComplete: true, segments: [{ type: 'free', points: strokePoints(8, 0, 0) }] },
		},
		{
			id: id('frame'),
			type: 'frame',
			x: 100,
			y: 700,
			props: { w: 500, h: 300, name: 'Open questions' },
		},
	])
	// two children inside the frame (x/y are relative to the frame)
	editor.createShapes([
		{ id: id('in-frame-1'), type: 'geo', parentId: id('frame'), x: 20, y: 40, props: { w: 120, h: 80, richText: toRichText('Q1') } },
		{ id: id('in-frame-2'), type: 'note', parentId: id('frame'), x: 200, y: 40, props: { richText: toRichText('Q2') } },
	])

	// arrows
	editor.createShapes([
		{
			id: id('arrow-bound'),
			type: 'arrow',
			x: 300,
			y: 160,
			props: { start: { x: 0, y: 0 }, end: { x: 300, y: 20 }, text: 'leads to', bend: 20, color: 'red', arrowheadStart: 'dot', labelPosition: 0.4 },
		},
		{
			id: id('arrow-loose'),
			type: 'arrow',
			x: 700,
			y: 500,
			props: { start: { x: 0, y: 0 }, end: { x: 150, y: 90 }, text: 'free arrow', dash: 'dotted' },
		},
		{
			id: id('arrow-half'),
			type: 'arrow',
			x: 1000,
			y: 300,
			props: { start: { x: 0, y: 0 }, end: { x: 120, y: 200 } },
		},
	])
	const bind = (
		arrow: TLShapeId,
		to: TLShapeId,
		terminal: 'start' | 'end',
		anchor = { x: 0.5, y: 0.5 },
		isPrecise = false
	) => ({
		type: 'arrow' as const,
		fromId: arrow,
		toId: to,
		props: { terminal, normalizedAnchor: anchor, isExact: false, isPrecise, snap: 'none' as const },
	})
	editor.createBindings<TLArrowBinding>([
		bind(id('arrow-bound'), id('rect'), 'start'),
		bind(id('arrow-bound'), id('ellipse'), 'end', { x: 0.3, y: 0.6 }, true),
		bind(id('arrow-half'), id('note'), 'start'),
	])

	// group
	editor.createShapes([
		{ id: id('g1'), type: 'geo', x: 700, y: 700, props: { geo: 'star', w: 80, h: 80 } },
		{ id: id('g2'), type: 'geo', x: 800, y: 720, props: { geo: 'triangle', w: 60, h: 60 } },
	])
	editor.groupShapes([id('g1'), id('g2')], { groupId: id('group') })

	// image
	const assetId = AssetRecordType.createId('dot') as TLAssetId
	editor.createAssets([
		{
			id: assetId,
			typeName: 'asset',
			type: 'image',
			meta: {},
			props: { name: 'dot.png', src: PNG, w: 1, h: 1, mimeType: 'image/png', isAnimated: false, fileSize: 70 },
		},
	])
	editor.createShape({
		id: id('image'),
		type: 'image',
		x: 1000,
		y: 700,
		props: { assetId, w: 64, h: 64, altText: 'a dot' },
	})

	// custom shape
	editor.createShape({
		id: id('card'),
		type: 'harness-card',
		x: 1200,
		y: 100,
		props: { w: 300, h: 180, artifactId: 'artifact-0001', title: 'Draft plan' },
	})

	// second page with one shape
	const page2 = PageRecordType.createId('second')
	editor.createPage({ id: page2, name: 'Archive' })
	editor.createShape({ id: id('p2-geo'), type: 'geo', parentId: page2, x: 10, y: 10, props: { w: 50, h: 50, geo: 'hexagon' } })

	// camera on page 1
	editor.setCurrentPage(page1)
	editor.setCamera({ x: -120, y: -80, z: 0.75 })

	const snapshot = getSnapshot(editor.store)
	const storeSnapshot = editor.store.getStoreSnapshot()
	writeFileSync(join(FIXTURES, 'v3-snapshot.json'), `${JSON.stringify(snapshot, null, '\t')}\n`)
	writeFileSync(join(FIXTURES, 'v3-store.json'), `${JSON.stringify(storeSnapshot, null, '\t')}\n`)

	const counts: Record<string, number> = {}
	for (const r of Object.values(storeSnapshot.store)) {
		const key = r.typeName === 'shape' ? `shape:${(r as any).type}` : r.typeName
		counts[key] = (counts[key] ?? 0) + 1
	}
	console.log('v3 record counts', counts)
	console.log('v3 camera', editor.getCamera())
	console.log('v3 harness-card sequence', storeSnapshot.schema.sequences['com.tldraw.shape.harness-card'])
	expect(Object.keys(storeSnapshot.store).length).toBeGreaterThan(20)
})
